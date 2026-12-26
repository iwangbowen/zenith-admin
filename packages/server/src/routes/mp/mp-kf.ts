import { OpenAPIHono } from '@hono/zod-openapi';
import { mpKfAccountContract } from '@zenith/shared/mp';
import { defineAutoDurableContractRoute } from '../../lib/contract-route';
import { validationHook } from '../../lib/openapi-schemas';
import { mpKfAccountService } from '../../services/mp/mp-kf.service';
import { mountCrud } from '../_crud';

const mpKfRouter = new OpenAPIHono({ defaultHook: validationHook });
const syncRoute = defineAutoDurableContractRoute(mpKfAccountContract.sync, {});

mountCrud(mpKfRouter, mpKfAccountContract, mpKfAccountService, {}, [syncRoute]);

export default mpKfRouter;
