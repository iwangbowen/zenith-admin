import type { FlowNodeType } from '../types';
import { DEFAULT_APPROVER_OPERATIONS } from '../constants';

/** 各节点类型的默认属性（原 NodeConfigDrawer.tsx 文件尾）。 */
export function getDefaultProps(type: FlowNodeType): Record<string, unknown> {
  switch (type) {
    case 'approver':
      return {
        approvalType: 'manual',
        assigneeType: 'user',
        assigneeIds: [],
        assigneeNames: [],
        approveMethod: 'or',
        rejectStrategy: 'terminate',
        operations: DEFAULT_APPROVER_OPERATIONS,
        fieldPermissions: {},
      };
    case 'handler':
      return {
        assigneeType: 'user',
        assigneeIds: [],
        assigneeNames: [],
        emptyStrategy: 'autoApprove',
        fieldPermissions: {},
      };
    case 'cc':
      return {
        assigneeType: 'user',
        assigneeIds: [],
        assigneeNames: [],
        onlyOnApprove: false,
        fieldPermissions: {},
      };
    case 'initiator':
      return {
        initiatorDesc: '',
        fieldPermissions: {},
      };
    case 'delay':
      return {
        delayType: 'fixed',
        delayValue: 1,
        delayUnit: 'hour',
      };
    case 'routeBranch':
      return {
        routeFieldKey: '',
      };
    case 'trigger':
      return {
        triggerType: 'webhook',
        callbackSignMode: 'hmacSha256',
        httpMethod: 'POST',
        webhookUrl: '',
        headers: '',
        bodyTemplate: '',
        onFailure: 'continue',
        maxRetries: 3,
        timeoutMs: 10000,
      };
    case 'subProcess':
      return {
        subProcessWaitChild: true,
        isAsync: false,
        subProcessMode: 'single',
        subProcessMultiExecution: 'parallel',
        subProcessOnChildReject: 'abort',
        subProcessInitiator: 'parentInitiator',
        subProcessIgnoreReject: false,
      };
    default:
      return {};
  }
}
