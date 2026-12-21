import type { CanonicalEntityType, EntityRelationItem } from '@zenith/shared/platform';
import type { RelationAccessContext, RelationAction, RelationActionLoaders, VisibleEntityAnchor } from './types';

/** Resolve navigation hints only for the already visible targets on this page. */
export async function addRelationActions(
  items: EntityRelationItem[],
  anchor: VisibleEntityAnchor,
  access: RelationAccessContext,
  loaders: RelationActionLoaders,
): Promise<EntityRelationItem[]> {
  if (access.user.impersonation?.readOnly) return items.map((item) => ({ ...item, action: undefined }));
  const groups = new Map<CanonicalEntityType, number[]>();
  for (const { ref } of items) {
    if (!loaders[ref.type] || !/^[1-9]\d*$/.test(ref.key)) continue;
    const id = Number(ref.key);
    if (!Number.isSafeInteger(id)) continue;
    const ids = groups.get(ref.type) ?? [];
    ids.push(id);
    groups.set(ref.type, ids);
  }
  const actions = new Map<CanonicalEntityType, ReadonlyMap<number, RelationAction>>();
  for (const [type, ids] of groups) {
    const resolve = await loaders[type]!();
    actions.set(type, await resolve(ids, anchor, access));
  }
  return items.map((item) => ({ ...item, action: actions.get(item.ref.type)?.get(Number(item.ref.key)) }));
}
