import { OpenAPIHono } from '@hono/zod-openapi';
import { departmentContract } from '@zenith/shared/identity';
import { defineContractRoute } from '../../lib/contract-route';
import { validationHook, okBody } from '../../lib/openapi-schemas';
import { defineScopeMembersRoute } from './_scope-members';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listDepartmentTree, listDepartmentsFlat, createDepartment, updateDepartment, deleteDepartment, getDepartment } =
  lazyService(() => import('../../services/identity/departments.service'));

const memberPreviewRoute = defineScopeMembersRoute({
  op: departmentContract.memberPreview,
  scopeType: 'department',
});

const departmentsRouter = new OpenAPIHono({ defaultHook: validationHook });

const listRoute = defineContractRoute(departmentContract.tree, {
  handler: async (c) => c.json(okBody(await listDepartmentTree(c.req.valid('query'))), 200),
});

const flatRoute = defineContractRoute(departmentContract.flat, {
  handler: async (c) => c.json(okBody(await listDepartmentsFlat()), 200),
});

mountCrud(
  departmentsRouter,
  departmentContract,
  { get: getDepartment, create: createDepartment, update: updateDepartment, remove: deleteDepartment },
  {},
  [listRoute, flatRoute, memberPreviewRoute],
);

export default departmentsRouter;
