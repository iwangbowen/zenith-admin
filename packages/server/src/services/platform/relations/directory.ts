import type { CanonicalEntityType } from '@zenith/shared/platform';
import type { EntityAnchorResolver, EntityRelationModule, RelationProvider, ResolveRelationAnchor } from './types';

/** Only the source-type index is constructed at startup. Each module's exports are checked when loaded. */
export function createEntityRelationRegistry(
  modules: readonly EntityRelationModule[],
  resolveAnchor: ResolveRelationAnchor,
  commonProviders: (
    type: CanonicalEntityType,
    supportedTypes: readonly CanonicalEntityType[],
  ) => readonly RelationProvider[],
) {
  const anchors = new Map<CanonicalEntityType, EntityAnchorResolver>();
  const anchorLoads = new Map<CanonicalEntityType, () => ReturnType<EntityRelationModule['load']>>();
  const sources = new Map<CanonicalEntityType, Array<() => ReturnType<EntityRelationModule['load']>>>();
  const providerCache = new Map<CanonicalEntityType, Promise<ReadonlyMap<string, RelationProvider>>>();

  for (const module of modules) {
    const sourceTypes = module.sourceTypes ?? module.anchorTypes;
    let loaded: ReturnType<EntityRelationModule['load']> | undefined;
    const load = () =>
      (loaded ??= module.load(resolveAnchor).then((manifest) => {
        const actualTypes = new Set(manifest.anchors.map((anchor) => anchor.type));
        if (
          actualTypes.size !== manifest.anchors.length ||
          actualTypes.size !== module.anchorTypes.length ||
          module.anchorTypes.some((type) => !actualTypes.has(type))
        ) {
          throw new Error(`Invalid entity resolver exports: ${module.anchorTypes.join(', ')}`);
        }
        for (const provider of manifest.relations) {
          if (!sourceTypes.includes(provider.sourceType))
            throw new Error(`Undeclared relation source: ${provider.key}`);
        }
        return manifest;
      }));
    for (const type of module.anchorTypes) {
      if (anchors.has(type)) throw new Error(`Duplicate entity resolver: ${type}`);
      const get = async () => (await load()).anchors.find((anchor) => anchor.type === type)!;
      anchorLoads.set(type, load);
      anchors.set(type, {
        type,
        resolve: async (ref, access) => (await get()).resolve(ref, access),
        resolveMany: async (keys, access) => (await get()).resolveMany(keys, access),
      });
    }
    for (const type of sourceTypes) {
      const readers = sources.get(type) ?? [];
      readers.push(load);
      sources.set(type, readers);
    }
  }

  for (const type of sources.keys()) {
    if (!anchors.has(type)) throw new Error(`Missing anchor resolver: ${type}`);
  }
  const supportedTypes = [...anchors.keys()];

  async function loadProviders(type: CanonicalEntityType): Promise<ReadonlyMap<string, RelationProvider>> {
    const manifests = await Promise.all((sources.get(type) ?? []).map((load) => load()));
    const candidates = manifests.flatMap(({ relations }) =>
      relations.filter((relation) => relation.sourceType === type),
    );
    const providers = new Map<string, RelationProvider>();
    for (const provider of [...candidates, ...commonProviders(type, supportedTypes)]) {
      if (provider.key !== provider.descriptor.key) throw new Error(`Mismatched relation descriptor: ${provider.key}`);
      if (providers.has(provider.key)) throw new Error(`Duplicate relation: ${provider.key}`);
      for (const target of provider.descriptor.targetTypes) {
        if (!anchors.has(target)) throw new Error(`Missing target resolver: ${target}`);
      }
      providers.set(provider.key, provider);
    }
    return providers;
  }

  return {
    anchors: anchors as ReadonlyMap<CanonicalEntityType, EntityAnchorResolver>,
    async prepareAnchor(type: CanonicalEntityType): Promise<void> {
      await anchorLoads.get(type)?.();
    },
    providersFor(type: CanonicalEntityType) {
      const existing = providerCache.get(type);
      if (existing) return existing;
      const pending = loadProviders(type);
      providerCache.set(type, pending);
      return pending;
    },
  };
}
