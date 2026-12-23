import { OpenAPIHono } from '@hono/zod-openapi';
import { positionContract } from '@zenith/shared/identity';
import { setAuditAfterData, setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute } from '../../lib/contract-route';
import { validationHook, okBody } from '../../lib/openapi-schemas';
import { defineScopeMembersRoute } from './_scope-members';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const {
  listAllPositions,
  listPositions,
  createPosition,
  updatePosition,
  deletePosition,
  batchDeletePositions,
  getPositionsBeforeAudit,
  getPositionBeforeAudit,
  getPosition,
  listPositionMembers,
  setPositionMembers,
  getPositionMembersBeforeAudit,
} = lazyService(() => import('../../services/identity/positions.service'));

const positionsRouter = new OpenAPIHono({ defaultHook: validationHook });

const allRoute = defineContractRoute(positionContract.all, {
  handler: async (c) => c.json(okBody(await listAllPositions()), 200),
});
const updatePositionRoute = defineContractRoute(positionContract.update, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const before = await getPositionBeforeAudit(id);
    if (before) setAuditBeforeData(c, before);
    const updated = await updatePosition(id, c.req.valid('json'));
    setAuditAfterData(c, updated);
    return c.json(okBody(updated, '更新成功'), 200);
  },
});

const batchDeleteRoute = defineContractRoute(positionContract.removeBatch, {
  handler: async (c) => {
    const { ids } = c.req.valid('json');
    const before = await getPositionsBeforeAudit(ids);
    if (before.length > 0) setAuditBeforeData(c, before);
    const { count } = await batchDeletePositions(ids);
    return c.json(okBody(null, `已删除 ${count} 个岗位`), 200);
  },
});
const listMembersRoute = defineContractRoute(positionContract.members, {
  handler: async (c) => c.json(okBody(await listPositionMembers(c.req.valid('param').id)), 200),
});

const memberPreviewRoute = defineScopeMembersRoute({
  op: positionContract.memberPreview,
  scopeType: 'position',
});

const setMembersRoute = defineContractRoute(positionContract.setMembers, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    const { userIds } = c.req.valid('json');
    const before = await getPositionMembersBeforeAudit(id);
    if (before) setAuditBeforeData(c, before);
    await setPositionMembers(id, userIds);
    const after = await getPositionMembersBeforeAudit(id);
    if (after) setAuditAfterData(c, after);
    return c.json(okBody(null, '保存成功'), 200);
  },
});

mountCrud(
  positionsRouter,
  positionContract,
  { list: listPositions, get: getPosition, create: createPosition, remove: deletePosition },
  { exclude: ['update', 'removeBatch'] },
  [allRoute, updatePositionRoute, batchDeleteRoute, listMembersRoute, memberPreviewRoute, setMembersRoute],
);

export default positionsRouter;
