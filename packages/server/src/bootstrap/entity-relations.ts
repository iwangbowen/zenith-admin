import { WORKFLOW_BUSINESS_ENTITY_TYPES } from '@zenith/shared/platform';
import type { EntityRelationModule, RelationActionLoaders } from '../services/platform/relations/types';

const workflowBusinessTypes = WORKFLOW_BUSINESS_ENTITY_TYPES.map(({ entityType }) => entityType);
const paymentFinancialTypes = [
  'payment.journal',
  'payment.recon-case',
  'payment.recon-adjustment',
  'payment.sharing-order',
  'payment.sharing-receiver',
  'payment.sharing-reversal',
  'payment.settlement-batch',
  'payment.notify-log',
] as const;

const modules = [
  {
    anchorTypes: ['member.wallet-transaction', 'member.vip-renewal'],
    sourceTypes: ['member.wallet-transaction', 'member.vip-renewal', 'member.member', 'payment.order'],
    load: () =>
      import('../services/member/member-fulfillment-relations.provider').then((m) => ({
        anchors: m.memberFulfillmentAnchors,
        relations: m.memberFulfillmentProviders,
      })),
  },
  {
    anchorTypes: ['iot.ota-task', 'iot.ota-device', 'iot.firmware'],
    sourceTypes: ['iot.ota-task', 'iot.ota-device', 'iot.firmware', 'iot.device'],
    load: () =>
      import('../services/iot/iot-ota-relations.provider').then((m) => ({
        anchors: m.iotOtaAnchors,
        relations: m.iotOtaProviders,
      })),
  },
  {
    anchorTypes: ['platform.managed-file', 'messaging.announcement'],
    sourceTypes: ['platform.managed-file', 'messaging.announcement', 'wiki.document'],
    load: () =>
      import('../services/files/business-file-relations.provider').then((m) => ({
        anchors: m.businessFileAnchors,
        relations: m.businessFileProviders,
      })),
  },
  {
    anchorTypes: ['payment.order', 'payment.refund', 'payment.dispute', 'payment.risk-hit', 'payment.risk-review'],
    load: () =>
      import('../services/payment/payment-relations.service').then((m) => ({
        anchors: m.paymentAnchorResolvers,
        relations: m.paymentRelationProviders,
      })),
  },
  {
    anchorTypes: paymentFinancialTypes,
    sourceTypes: [...paymentFinancialTypes, 'payment.order', 'payment.refund'],
    load: () =>
      import('../services/payment/payment-financial-relations.service').then((m) => ({
        anchors: m.paymentFinancialAnchorResolvers,
        relations: m.paymentFinancialRelationProviders,
      })),
  },
  {
    anchorTypes: ['identity.user'],
    load: () =>
      import('../services/identity/user-relation-anchor').then((m) => ({
        anchors: [m.identityUserAnchor],
        relations: [],
      })),
  },
  {
    anchorTypes: ['member.member'],
    load: () =>
      import('../services/member/member-relation-anchor').then((m) => ({ anchors: [m.memberAnchor], relations: [] })),
  },
  {
    anchorTypes: [],
    sourceTypes: ['identity.user', 'member.member'],
    load: () =>
      import('../services/payment/account-payment-relations.provider').then((m) => ({
        anchors: [],
        relations: [m.identityUserPaymentsProvider, m.memberPaymentsProvider],
      })),
  },
  {
    anchorTypes: ['iot.device', 'iot.alarm'],
    load: () =>
      import('../services/iot/iot-device-relations.provider').then((m) => ({
        anchors: m.iotAnchorResolvers,
        relations: m.iotRelationProviders,
      })),
  },
  {
    anchorTypes: ['cms.content'],
    load: () =>
      import('../services/cms/cms-content-relations.provider').then((m) => ({
        anchors: [m.cmsContentAnchor],
        relations: [m.cmsContentRelatedProvider],
      })),
  },
  {
    anchorTypes: ['workflow.instance', 'workflow.task'],
    load: () =>
      import('../services/workflow/workflow-relations.provider').then((m) => ({
        anchors: m.workflowAnchorResolvers,
        relations: m.workflowRelationProviders,
      })),
  },
  {
    anchorTypes: ['drive.file'],
    load: () =>
      import('../services/drive/drive-relations.provider').then((m) => ({
        anchors: m.driveAnchorResolvers,
        relations: m.driveRelationProviders,
      })),
  },
  {
    anchorTypes: ['wiki.document'],
    load: () =>
      import('../services/wiki/wiki-relations.provider').then((m) => ({
        anchors: m.wikiAnchorResolvers,
        relations: m.wikiRelationProviders,
      })),
  },
  {
    anchorTypes: ['tasks.async'],
    load: () =>
      import('../services/tasks/tasks-relations.provider').then((m) => ({
        anchors: m.taskAnchorResolvers,
        relations: [],
      })),
  },
  {
    anchorTypes: ['platform.operation-log', 'notification.outbox'],
    load: () =>
      import('../services/platform/relations/providers/subjects.provider').then((m) => ({
        anchors: m.subjectAnchorResolvers,
        relations: [],
      })),
  },
  {
    anchorTypes: ['biz.leave'],
    sourceTypes: [...workflowBusinessTypes, 'workflow.instance'],
    load: (resolve) =>
      import('../services/workflow/workflow-business-relations.service').then((m) => ({
        anchors: m.workflowBusinessAnchorResolvers,
        relations: m.createWorkflowBusinessRelationProviders(resolve),
      })),
  },
  {
    anchorTypes: ['workflow.archive'],
    sourceTypes: [...workflowBusinessTypes, 'workflow.instance', 'workflow.archive'],
    load: () =>
      import('../services/workflow/workflow-archive-relations.service').then((m) => ({
        anchors: m.workflowArchiveAnchorResolvers,
        relations: m.workflowArchiveRelationProviders,
      })),
  },
  {
    anchorTypes: ['workflow.attachment'],
    sourceTypes: [...workflowBusinessTypes, 'workflow.instance', 'workflow.task', 'workflow.attachment'],
    load: () =>
      import('../services/workflow/workflow-attachment-relations.service').then((m) => ({
        anchors: m.workflowAttachmentAnchorResolvers,
        relations: m.workflowAttachmentRelationProviders,
      })),
  },
] satisfies readonly EntityRelationModule[];

const actions: RelationActionLoaders = {
  'payment.refund': () =>
    import('../services/payment/payment-relation-actions').then((m) => m.findRefundRelationActions),
  'tasks.async': () => import('../services/tasks/task-relation-actions').then((m) => m.findTaskRelationActions),
  'iot.alarm': () => import('../services/iot/iot-relation-actions').then((m) => m.findAlarmRelationActions),
  'workflow.task': () =>
    import('../services/workflow/workflow-relation-actions').then((m) => m.findApprovalTaskRelationActions),
  'workflow.instance': () =>
    import('../services/workflow/workflow-relation-actions').then((m) => m.findApprovalInstanceRelationActions),
};

export async function declareEntityRelations(): Promise<void> {
  const { registerEntityRelationModules } = await import('../services/platform/relations/registry');
  registerEntityRelationModules(modules, actions);
}
