import type { RetentionPolicyDefinition } from './types';
import { CMS_POLICIES_HEAD, CMS_POLICIES } from './policies-cms';
import { PAYMENT_POLICIES_HEAD, PAYMENT_POLICIES } from './policies-payment';
import { SYSTEM_POLICIES } from './policies-system';
import { ANALYTICS_POLICIES } from './policies-analytics';
import { MEMBER_POLICIES } from './policies-member';
import { OPENPLATFORM_POLICIES } from './policies-openplatform';
import { WORKFLOW_POLICIES } from './policies-workflow';
import { REPORT_POLICIES } from './policies-report';
import { MISC_POLICIES } from './policies-misc';
import { DRIVE_POLICIES } from './policies-drive';

/**
 * 全库数据保留策略声明（SSOT）。
 *
 * 新增 append-only 表时必须在此登记，`retention-coverage.test.ts` 会校验覆盖率。
 * 声明的 `defaultDays` 仅在策略首次注册时写入 `retention_policies` 表；
 * 之后管理员在后台调整的值不会被重启覆盖。
 */
export const RETENTION_POLICIES: readonly RetentionPolicyDefinition[] = [
  ...CMS_POLICIES_HEAD,
  ...PAYMENT_POLICIES_HEAD,
  ...SYSTEM_POLICIES,
  ...ANALYTICS_POLICIES,
  ...PAYMENT_POLICIES,
  ...MEMBER_POLICIES,
  ...OPENPLATFORM_POLICIES,
  ...WORKFLOW_POLICIES,
  ...REPORT_POLICIES,
  ...CMS_POLICIES,
  ...MISC_POLICIES,
  ...DRIVE_POLICIES,
];

export function findPolicy(key: string): RetentionPolicyDefinition | undefined {
  return RETENTION_POLICIES.find((policy) => policy.key === key);
}
