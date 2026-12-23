import { registerJobHandler, registerJobSettlementHandler } from '../registry';

registerJobHandler('automation_action', async (context) =>
  (await import('../../../services/workflow/workflow-automation-runtime')).executeWorkflowAutomationAction(context),
);
registerJobSettlementHandler('automation_action', async (tx, job) =>
  (await import('../../../services/workflow/workflow-automation-runtime')).settleWorkflowAutomationAction(tx, job),
);
