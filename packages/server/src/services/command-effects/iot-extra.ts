import { clearIotDesired, setIotDesired } from '../iot/iot-shadow.service';
import { deleteIotFirmware } from '../iot/iot-firmware.service';
import { cancelIotOtaTask, createIotOtaTask, releaseNextIotOtaBatch, resumeIotOtaTask } from '../iot/iot-ota.service';
import { sendIotCommand } from '../iot/iot-telemetry.service';
import { inputBody, inputParams, registerPayloadEffect } from './payload';

export function registerIotExtraCommandEffects(): void {
  registerPayloadEffect('iot.devices.id.commands.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return sendIotCommand(id, inputBody(input) as unknown as Parameters<typeof sendIotCommand>[1]);
  });
  registerPayloadEffect('iot.devices.id.shadow.desired.put', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return setIotDesired(id, inputBody(input) as unknown as Parameters<typeof setIotDesired>[1]);
  });
  registerPayloadEffect('iot.devices.id.shadow.desired.delete', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return clearIotDesired(id);
  });
  registerPayloadEffect('iot.firmwares.id.delete', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    await deleteIotFirmware(id);
    return null;
  });
  registerPayloadEffect('iot.ota.tasks.post', async ({ input }) =>
    createIotOtaTask(inputBody(input) as unknown as Parameters<typeof createIotOtaTask>[0]),
  );
  registerPayloadEffect('iot.ota.tasks.id.cancel.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return cancelIotOtaTask(id);
  });
  registerPayloadEffect('iot.ota.tasks.id.release.next.batch.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return releaseNextIotOtaBatch(id);
  });
  registerPayloadEffect('iot.ota.tasks.id.resume.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return resumeIotOtaTask(id);
  });
}
