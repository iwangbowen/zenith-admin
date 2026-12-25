import { HTTPException } from 'hono/http-exception';
import { requireRow } from '../../lib/db-assert';
import type { OpenPrincipal } from '../../middleware/open-gateway';
import { findOpenIotDeviceBySn } from '../iot/iot-open.service';
import { setIotDesiredForDevice } from '../iot/iot-shadow.service';
import { sendIotCommandToDevice } from '../iot/iot-telemetry.service';
import { cancelOpenPaymentIntent, type OpenPaymentPrincipal } from '../payment/payment-open.service';
import { inputBody, inputParams, registerPayloadEffect } from './payload';

function openPrincipalOf(actor: { openPrincipal?: unknown } | null): OpenPrincipal {
  if (!actor?.openPrincipal) throw new HTTPException(401, { message: '命令缺少开放平台调用主体' });
  return actor.openPrincipal as OpenPrincipal;
}

function paymentPrincipalOf(actor: { openPrincipal?: unknown } | null): OpenPaymentPrincipal {
  const principal = openPrincipalOf(actor);
  return {
    app: {
      id: principal.app.id,
      environment: principal.app.environment,
      clientId: principal.app.clientId,
    },
    tenantId: principal.tenantId,
    channel: principal.channel,
    userId: principal.userId,
  };
}

export function registerOpenV1CommandEffects(): void {
  registerPayloadEffect('open.v1.payments.intents.paymentNo.cancel.post', async ({ input, actor }) => {
    const { paymentNo } = inputParams(input) as { paymentNo: string };
    return cancelOpenPaymentIntent(
      paymentPrincipalOf((actor ?? null) as { openPrincipal?: unknown } | null),
      paymentNo,
    );
  });

  registerPayloadEffect('open.v1.iot.devices.sn.commands.post', async ({ input }) => {
    const { sn } = inputParams(input) as { sn: string };
    const device = requireRow(await findOpenIotDeviceBySn(sn), `设备 ${sn} 不存在`);
    const cmd = await sendIotCommandToDevice(
      device,
      inputBody(input) as unknown as Parameters<typeof sendIotCommandToDevice>[1],
    );
    return {
      commandId: cmd.id,
      service: cmd.service,
      status: cmd.status,
      expireAt: cmd.expireAt,
    };
  });

  registerPayloadEffect('open.v1.iot.devices.sn.desired.post', async ({ input }) => {
    const { sn } = inputParams(input) as { sn: string };
    const device = requireRow(await findOpenIotDeviceBySn(sn), `设备 ${sn} 不存在`);
    const shadow = await setIotDesiredForDevice(
      device,
      inputBody(input) as unknown as Parameters<typeof setIotDesiredForDevice>[1],
    );
    return {
      reported: shadow.reported,
      desired: shadow.desired,
      desiredVersion: shadow.desiredVersion,
      reportedAt: shadow.reportedAt,
      desiredAt: shadow.desiredAt,
    };
  });
}
