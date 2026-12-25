/**
 * 预授权管理路由。
 * 发起冻结（沙箱即时生效）、转支付（生成正式交易并履约）、解冻、列表。
 */
import { OpenAPIHono } from '@hono/zod-openapi';
import { paymentPreauthContract } from '@zenith/shared/payment';
import { setAuditBeforeData } from '../../middleware/guard';
import { defineDurableContractRoute } from '../../lib/contract-route';
import { validationHook } from '../../lib/openapi-schemas';
import { captureCommandActor } from '../../lib/command-kernel/effects/actor';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { ensurePreauth, listPreauths } = lazyService(() => import('../../services/payment/payment-preauth.service'));

const router = new OpenAPIHono({ defaultHook: validationHook });
const createPreauthRoute = defineDurableContractRoute(paymentPreauthContract.create, {
  accept: async (c) => ({
    effects: [
      {
        effectKey: 'freeze',
        effectType: 'payment.preauth.create',
        payload: { input: c.req.valid('json'), actor: captureCommandActor() },
      },
    ],
  }),
});

const captureRoute = defineDurableContractRoute(paymentPreauthContract.capture, {
  accept: async (c) => {
    const { id } = c.req.valid('param');
    const { applicationId } = c.req.valid('query');
    setAuditBeforeData(c, await ensurePreauth(id, applicationId));
    return {
      effects: [
        {
          effectKey: 'capture',
          effectType: 'payment.preauth.capture',
          payload: { id, applicationId, input: c.req.valid('json'), actor: captureCommandActor() },
        },
      ],
    };
  },
});

const releaseRoute = defineDurableContractRoute(paymentPreauthContract.release, {
  accept: async (c) => {
    const { id } = c.req.valid('param');
    const { applicationId } = c.req.valid('query');
    setAuditBeforeData(c, await ensurePreauth(id, applicationId));
    return {
      effects: [
        {
          effectKey: 'release',
          effectType: 'payment.preauth.release',
          payload: { id, applicationId, actor: captureCommandActor() },
        },
      ],
    };
  },
});

const recoverRoute = defineDurableContractRoute(paymentPreauthContract.recover, {
  accept: async (c) => ({
    effects: [
      {
        effectKey: 'recover',
        effectType: 'payment.preauth.recover',
        payload: {
          id: c.req.valid('param').id,
          applicationId: c.req.valid('query').applicationId,
          actor: captureCommandActor(),
        },
      },
    ],
  }),
});

mountCrud(router, paymentPreauthContract, { list: listPreauths }, { exclude: ['create'] }, [
  createPreauthRoute,
  captureRoute,
  releaseRoute,
  recoverRoute,
]);

export default router;
