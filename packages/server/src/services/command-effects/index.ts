import { registerPaymentCommandEffects } from './payment';
import { registerPaymentOpsCommandEffects } from './payment-ops';
import { registerPaymentExtraCommandEffects } from './payment-extra';
import { registerMpCommandEffects } from './mp';
import { registerMpExtraCommandEffects } from './mp-extra';
import { registerAiCommandEffects } from './ai';
import { registerPlatformMiscCommandEffects } from './platform-misc';
import { registerOpsInfraCommandEffects } from './ops-infra';
import { registerCmsExtraCommandEffects } from './cms-extra';
import { registerDriveExtraCommandEffects } from './drive-extra';
import { registerFilesExtraCommandEffects } from './files-extra';
import { registerIotExtraCommandEffects } from './iot-extra';
import { registerOpenV1CommandEffects } from './open-v1';

/** 由 bootstrap 注册到 Command Kernel；Worker / API 仅在首次提交或执行 durable 命令时加载。 */
export function loadCommandEffectHandlers(): void {
  registerPaymentCommandEffects();
  registerPaymentOpsCommandEffects();
  registerPaymentExtraCommandEffects();
  registerMpCommandEffects();
  registerMpExtraCommandEffects();
  registerAiCommandEffects();
  registerPlatformMiscCommandEffects();
  registerOpsInfraCommandEffects();
  registerCmsExtraCommandEffects();
  registerDriveExtraCommandEffects();
  registerFilesExtraCommandEffects();
  registerIotExtraCommandEffects();
  registerOpenV1CommandEffects();
}
