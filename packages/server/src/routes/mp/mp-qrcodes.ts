import { OpenAPIHono } from '@hono/zod-openapi';
import { mpQrcodeContract } from '@zenith/shared/mp';
import { defineDurableContractRoute } from '../../lib/contract-route';
import { validationHook } from '../../lib/openapi-schemas';
import { captureCommandActor } from '../../lib/command-kernel/effects/actor';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listMpQrcodes, deleteMpQrcode, getMpQrcodeBeforeAudit } = lazyService(
  () => import('../../services/mp/mp-qrcode.service'),
);

const mpQrcodesRouter = new OpenAPIHono({ defaultHook: validationHook });
const createRouteDef = defineDurableContractRoute(mpQrcodeContract.create, {
  accept: async (c) => ({
    effects: [
      {
        effectKey: 'create',
        effectType: 'mp.qrcode.create',
        payload: { input: c.req.valid('json'), actor: captureCommandActor() },
      },
    ],
  }),
});

mountCrud(
  mpQrcodesRouter,
  mpQrcodeContract,
  { list: listMpQrcodes, get: getMpQrcodeBeforeAudit, remove: deleteMpQrcode },
  { exclude: ['create'] },
  [createRouteDef],
);

export default mpQrcodesRouter;
