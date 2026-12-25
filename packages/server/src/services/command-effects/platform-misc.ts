import { executeOpenApiDebugRequest } from '../open-platform/open-api-debug.service';
import { syncIdentityProviderUsers } from '../identity/identity-providers.service';
import { sendTestEmail } from '../messaging/email-config.service';
import { sendEmail } from '../messaging/email-send-logs.service';
import { sendSms } from '../messaging/sms-send-logs.service';
import { testPushSend } from '../messaging/push-configs.service';
import { testRule } from '../platform/monitor-alert.service';
import { actOnSqlMonitorSession, resetSqlMonitorStats } from '../platform/sql-monitor.service';
import { askChatbi } from '../report/report-chatbi.service';
import { createCronJob, deleteCronJob, runCronJob, setCronJobStatus, updateCronJob } from '../tasks/cron-jobs.service';
import { runSystemSchedulerTask } from '../tasks/system-scheduler.service';
import { inputBody, inputParams, registerPayloadEffect } from './payload';

export function registerPlatformMiscCommandEffects(): void {
  registerPayloadEffect('identity.providers.id.sync.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return syncIdentityProviderUsers(id, inputBody(input) as Parameters<typeof syncIdentityProviderUsers>[1]);
  });

  registerPayloadEffect('developer.apps.id.debug.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return executeOpenApiDebugRequest(id, inputBody(input) as Parameters<typeof executeOpenApiDebugRequest>[1]);
  });

  registerPayloadEffect('report.chatbi.sessions.id.ask.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return askChatbi(id, inputBody(input) as Parameters<typeof askChatbi>[1]);
  });

  registerPayloadEffect('email.config.test.post', async ({ input }) => {
    const { email } = inputBody(input) as { email: string };
    await sendTestEmail(email);
    return null;
  });

  registerPayloadEffect('email.send.logs.test.send.post', async ({ input, clientIp }) => {
    return sendEmail(inputBody(input) as Parameters<typeof sendEmail>[0], 'manual', clientIp);
  });

  registerPayloadEffect('sms.send.logs.test.send.post', async ({ input, clientIp }) => {
    return sendSms(inputBody(input) as Parameters<typeof sendSms>[0], 'manual', clientIp);
  });

  registerPayloadEffect('push.configs.id.test.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return testPushSend(id, inputBody(input) as Parameters<typeof testPushSend>[1]);
  });

  registerPayloadEffect('monitor.alerts.id.test.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return testRule(id);
  });

  registerPayloadEffect('sql.monitor.sessions.action.post', async ({ input }) => {
    return actOnSqlMonitorSession(inputBody(input) as Parameters<typeof actOnSqlMonitorSession>[0]);
  });

  registerPayloadEffect('sql.monitor.reset.post', async () => resetSqlMonitorStats());

  registerPayloadEffect('cron.jobs.post', async ({ input }) => {
    return createCronJob(inputBody(input) as unknown as Parameters<typeof createCronJob>[0]);
  });

  registerPayloadEffect('cron.jobs.id.put', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return updateCronJob(id, inputBody(input) as unknown as Parameters<typeof updateCronJob>[1]);
  });

  registerPayloadEffect('cron.jobs.id.delete', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    await deleteCronJob(id);
    return null;
  });

  registerPayloadEffect('cron.jobs.id.run.post', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    await runCronJob(id);
    return null;
  });

  registerPayloadEffect('cron.jobs.id.status.put', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    const { status } = inputBody(input) as { status: 'enabled' | 'disabled' };
    await setCronJobStatus(id, status);
    return null;
  });

  registerPayloadEffect('system.scheduler.tasks.name.run.post', async ({ input }) => {
    const { name } = inputParams(input) as { name: string };
    return runSystemSchedulerTask(name);
  });
}
