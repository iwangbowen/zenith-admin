/**
 * 签约代扣管理路由：签约协议 + 扣款计划。
 * 扣款计划 CRUD、签约协议列表/详情、创建签约（演示）、解约/暂停/恢复、手动补扣。
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { paymentDeductPlanContract, paymentSigningContract } from '@zenith/shared/payment';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineContractRoute, defineDurableContractRoute } from '../../lib/contract-route';
import { okBody, validationHook } from '../../lib/openapi-schemas';
import { captureCommandActor } from '../../lib/command-kernel/effects/actor';
import { lazyService } from '../../lib/lazy-service';
const {
  createDeductPlan,
  deleteDeductPlan,
  ensureWritableContract,
  ensureDeductPlan,
  getContract,
  allDeductPlans,
  listContracts,
  listDeductPlans,
  pauseContract,
  resumeContract,
  updateDeductPlan,
} = lazyService(() => import('../../services/payment/payment-contract.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });

// ─── 扣款计划 ─────────────────────────────────────────────────────────────────

const listPlansRoute = defineContractRoute(paymentDeductPlanContract.deductPlans, {
  handler: async (c) => c.json(okBody(await listDeductPlans(c.req.valid('query'))), 200),
});

const allPlansRoute = defineContractRoute(paymentDeductPlanContract.deductPlansAll, {
  handler: async (c) => c.json(okBody(await allDeductPlans()), 200),
});

const createPlanRoute = defineContractRoute(paymentDeductPlanContract.createDeductPlan, {
  handler: async (c) => c.json(okBody(await createDeductPlan(c.req.valid('json')), '创建成功'), 200),
});

const updatePlanRoute = defineContractRoute(paymentDeductPlanContract.updateDeductPlan, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await ensureDeductPlan(id));
    return c.json(okBody(await updateDeductPlan(id, c.req.valid('json')), '更新成功'), 200);
  },
});

const deletePlanRoute = defineContractRoute(paymentDeductPlanContract.removeDeductPlan, {
  handler: async (c) => {
    const { id } = c.req.valid('param');
    setAuditBeforeData(c, await ensureDeductPlan(id));
    await deleteDeductPlan(id);
    return c.json(okBody(null, '删除成功'), 200);
  },
});

// ─── 签约协议 ─────────────────────────────────────────────────────────────────

const listContractsRoute = defineContractRoute(paymentSigningContract.contracts, {
  handler: async (c) => c.json(okBody(await listContracts(c.req.valid('query'))), 200),
});

const contractDetailRoute = defineContractRoute(paymentSigningContract.contractDetail, {
  handler: async (c) =>
    c.json(okBody(await getContract(c.req.valid('param').id, c.req.valid('query').applicationId)), 200),
});

const createContractRoute = defineDurableContractRoute(paymentSigningContract.createContract, {
  accept: async (c) => ({
    effects: [
      {
        effectKey: 'sign',
        effectType: 'payment.contract.create',
        payload: { input: c.req.valid('json'), actor: captureCommandActor() },
      },
    ],
  }),
});

const terminateRoute = defineDurableContractRoute(paymentSigningContract.terminateContract, {
  accept: async (c) => {
    const { id } = c.req.valid('param');
    const { applicationId } = c.req.valid('query');
    const row = await ensureWritableContract(id, applicationId);
    setAuditBeforeData(c, row);
    return {
      effects: [
        {
          effectKey: 'terminate',
          effectType: 'payment.contract.terminate',
          payload: { id, applicationId, actor: captureCommandActor() },
        },
      ],
    };
  },
});

const pauseRoute = defineContractRoute(paymentSigningContract.pauseContract, {
  handler: async (c) =>
    c.json(okBody(await pauseContract(c.req.valid('param').id, c.req.valid('query').applicationId), '已暂停'), 200),
});

const resumeRoute = defineContractRoute(paymentSigningContract.resumeContract, {
  handler: async (c) =>
    c.json(okBody(await resumeContract(c.req.valid('param').id, c.req.valid('query').applicationId), '已恢复'), 200),
});

const deductNowRoute = defineDurableContractRoute(paymentSigningContract.deductContract, {
  accept: async (c) => ({
    effects: [
      {
        effectKey: 'deduct',
        effectType: 'payment.contract.deduct',
        payload: {
          id: c.req.valid('param').id,
          applicationId: c.req.valid('query').applicationId,
          actor: captureCommandActor(),
        },
      },
    ],
  }),
});

const recoverContractRoute = defineDurableContractRoute(paymentSigningContract.recoverContract, {
  accept: async (c) => ({
    effects: [
      {
        effectKey: 'recover',
        effectType: 'payment.contract.recover',
        payload: {
          id: c.req.valid('param').id,
          applicationId: c.req.valid('query').applicationId,
          actor: captureCommandActor(),
        },
      },
    ],
  }),
});

router.openapiRoutes([
  listPlansRoute,
  allPlansRoute,
  createPlanRoute,
  updatePlanRoute,
  deletePlanRoute,
  listContractsRoute,
  contractDetailRoute,
  createContractRoute,
  terminateRoute,
  pauseRoute,
  resumeRoute,
  deductNowRoute,
  recoverContractRoute,
] as const);

export default router;
