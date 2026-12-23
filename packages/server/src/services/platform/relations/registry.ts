import { HTTPException } from 'hono/http-exception';
import {
  entityRelationPageSchema,
  entityRelationsResponseSchema,
  entityRelationsContract,
  explainEntityRelation,
  type CanonicalEntityRef,
  type CanonicalEntityType,
  type EntityRelationsResponse,
  type EntityRelationPage,
} from '@zenith/shared/platform';
import type { QueryOutputOf } from '@zenith/shared/core';
import { isLicenseFeatureKey } from '@zenith/shared/licensing';
import { hasPermission } from '../../../lib/context';
import { isFeatureEnabled } from '../../../lib/licensing';
import type {
  EntityRelationModule,
  RelationAccessContext,
  RelationActionLoaders,
  RelationProvider,
  VisibleEntityAnchor,
} from './types';
import { subjectProviders } from './providers/subjects.provider';
import { reverseSubjectProviders } from './providers/reverse-subjects.provider';
import { readRelationCursor, signRelationCursor } from './cursor';
import { isStatementTimeout, withRelationRead } from './runtime';
import { summarizeRelationProviders } from './summary';
import { manualLinksProvider, writeEntityLink } from './edges.service';
import { assertSupportedRelationFilters, normalizeRelationFilters } from './filters';
import { addRelationActions } from './actions';
import { anchorRefKey, resolveAnchorBatch } from './anchor-resolution';
import { createEntityRelationRegistry } from './directory';

let directory: ReturnType<typeof createEntityRelationRegistry> | undefined;
let actionLoaders: RelationActionLoaders = {};

export function registerEntityRelationModules(
  modules: readonly EntityRelationModule[],
  actions: RelationActionLoaders,
): void {
  if (directory) throw new Error('Entity relation registry already assembled');
  let reverseProviders: readonly RelationProvider[] | undefined;
  directory = createEntityRelationRegistry(modules, resolveVisibleEntityAnchor, (type, supported) => {
    if (!supported.includes(type)) return [];
    reverseProviders ??= reverseSubjectProviders(supported, resolveVisibleEntityAnchor, resolveVisibleEntityAnchors);
    return [
      ...subjectProviders(type),
      ...reverseProviders.filter((provider) => provider.sourceType === type),
      manualLinksProvider(type, supported, resolveVisibleEntityAnchor),
    ];
  });
  actionLoaders = Object.freeze({ ...actions });
}

export function getEntityRelationRegistry() {
  if (!directory) throw new Error('Entity relation registry has not been assembled');
  return directory;
}

export async function changeEntityLink(
  source: CanonicalEntityRef,
  target: CanonicalEntityRef,
  remove: boolean,
  options?: Parameters<typeof writeEntityLink>[4],
) {
  const registry = getEntityRelationRegistry();
  await Promise.all([registry.prepareAnchor(source.type), registry.prepareAnchor(target.type)]);
  return writeEntityLink(resolveVisibleEntityAnchor, source, target, remove, options);
}

export async function canUseEntityType(type: CanonicalEntityType): Promise<boolean> {
  const domain = type.split('.')[0];
  return !isLicenseFeatureKey(domain) || isFeatureEnabled(domain);
}
export async function resolveVisibleEntityAnchor(
  type: CanonicalEntityType,
  key: string,
  access: RelationAccessContext,
): Promise<VisibleEntityAnchor> {
  const anchors = await resolveVisibleEntityAnchors([{ type, key }], access);
  const anchor = anchors.get(anchorRefKey({ type, key }));
  if (!anchor) throw new HTTPException(404, { message: '对象不存在或无权查看' });
  return anchor;
}
export function resolveVisibleEntityAnchors(
  refs: readonly VisibleEntityAnchor['ref'][],
  access: RelationAccessContext,
) {
  return resolveAnchorBatch(getEntityRelationRegistry().anchors, refs, access, canUseEntityType);
}
export async function canDiscover(provider: RelationProvider): Promise<boolean> {
  if (provider.permissions !== 'authenticated' && !(await hasPermission(...provider.permissions))) return false;
  for (const permission of provider.allPermissions ?? []) if (!(await hasPermission(permission))) return false;
  // Polymorphic groups authorize each returned target; an unrelated disabled domain must not hide the whole group.
  if (!provider.key.endsWith('.links') && !provider.key.endsWith('.subjects')) {
    for (const type of provider.descriptor.targetTypes) if (!(await canUseEntityType(type))) return false;
  }
  return true;
}
export function relationCursorScope(
  anchor: VisibleEntityAnchor,
  operation: string,
  access: RelationAccessContext,
): string {
  return JSON.stringify([
    anchor.ref.type,
    anchor.ref.key,
    anchor.tenantId,
    operation,
    access.user.userId,
    access.user.tenantId,
    access.user.viewingTenantId,
    access.user.impersonation,
  ]);
}

export async function describeEntityRelations(
  input: { type: CanonicalEntityType; key: string },
  caller: Pick<RelationAccessContext, 'user'>,
): Promise<EntityRelationsResponse> {
  const registry = getEntityRelationRegistry();
  await registry.prepareAnchor(input.type);
  const available = await registry.providersFor(input.type);
  return withRelationRead('describe', caller, async (access) => {
    const anchor = await resolveVisibleEntityAnchor(input.type, input.key, access);
    const providers = [];
    for (const provider of available.values()) {
      if ((provider.appliesTo && !provider.appliesTo(anchor)) || !(await canDiscover(provider))) continue;
      providers.push(provider);
    }
    const sections = await summarizeRelationProviders(providers, anchor, access);
    return entityRelationsResponseSchema.parse({
      anchor: { ref: anchor.ref, title: anchor.title },
      sections,
      canManageLinks: await hasPermission('system:relation:manage'),
    });
  }).catch((error: unknown) => {
    if (isStatementTimeout(error)) throw new HTTPException(503, { message: '对象查询超时，请稍后重试' });
    throw error;
  });
}
export async function listEntityRelation(
  input: { type: CanonicalEntityType; key: string; sectionKey: string } & QueryOutputOf<
    typeof entityRelationsContract.section
  >,
  caller: Pick<RelationAccessContext, 'user'>,
): Promise<EntityRelationPage> {
  const registry = getEntityRelationRegistry();
  await registry.prepareAnchor(input.type);
  const available = await registry.providersFor(input.type);
  let authorized = false;
  try {
    return await withRelationRead('section', caller, async (access) => {
      const anchor = await resolveVisibleEntityAnchor(input.type, input.key, access);
      const provider = available.get(input.sectionKey);
      if (
        !provider ||
        provider.sourceType !== anchor.ref.type ||
        (provider.appliesTo && !provider.appliesTo(anchor)) ||
        !(await canDiscover(provider))
      )
        throw new HTTPException(404, { message: '关联分组不存在或无权查看' });
      const filters = normalizeRelationFilters(input);
      assertSupportedRelationFilters(filters, provider.descriptor.filters);
      const scope = relationCursorScope(anchor, `${provider.key}:${JSON.stringify(filters)}`, access);
      const cursor = readRelationCursor(input.cursor, scope);
      authorized = true;
      const result = await provider.list(anchor, { cursor, limit: input.limit, access, filters });
      const actionableItems = await addRelationActions(result.items, anchor, access, actionLoaders);
      return entityRelationPageSchema.parse({
        ...result,
        items: actionableItems.map((item) => ({
          ...item,
          title: item.title.slice(0, 160),
          subtitle: item.subtitle?.slice(0, 240),
          description: item.description?.slice(0, 500),
          origin: {
            explanation: explainEntityRelation(provider.descriptor),
            ...item.origin,
            kind: provider.descriptor.kind,
          },
        })),
        nextCursor: result.nextCursor ? signRelationCursor(result.nextCursor, scope) : null,
      });
    });
  } catch (error) {
    if (authorized && isStatementTimeout(error))
      return { items: [], nextCursor: null, hasMore: false, degraded: 'timeout' };
    if (isStatementTimeout(error)) throw new HTTPException(503, { message: '对象查询超时，请稍后重试' });
    throw error;
  }
}
