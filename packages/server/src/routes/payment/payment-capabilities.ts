import { OpenAPIHono } from '@hono/zod-openapi';
import { paymentCapabilityContract } from '@zenith/shared/payment';
import { validationHook } from '../../lib/openapi-schemas';

import { mountCrud } from '../_crud';
import { lazyService } from '../../lib/lazy-service';
const { listEffectivePaymentCapabilities } = lazyService(
  () => import('../../services/payment/payment-capability.service'),
);

const router = new OpenAPIHono({ defaultHook: validationHook });

mountCrud(router, paymentCapabilityContract, { list: listEffectivePaymentCapabilities });

export default router;
