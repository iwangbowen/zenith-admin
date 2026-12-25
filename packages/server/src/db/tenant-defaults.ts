/**
 * 租户级默认配置初始化。
 *
 * 会员等级/标签/签到规则/签到设置/签到里程碑与流程远程数据源已改为租户级配置：
 * - 平台默认行使用 tenant_id = null，供全局会员/系统流程使用；
 * - 每个租户创建时复制一份默认配置，后续由租户管理员独立维护。
 */
import {
  SEED_CHECKIN_MILESTONES,
  SEED_MEMBER_LEVELS,
  SEED_MEMBER_TAGS,
  SEED_WORKFLOW_DATA_SOURCES,
} from '@zenith/shared/seed';
import type { DbExecutor } from './types';
import {
  checkinMilestones,
  checkinRules,
  checkinSettings,
  memberLevels,
  memberTags,
  workflowDataSources,
} from './schema';

export async function seedMemberConfigDefaults(executor: DbExecutor, tenantId: number | null): Promise<void> {
  await executor
    .insert(memberLevels)
    .values(
      SEED_MEMBER_LEVELS.map(({ name, level, growthThreshold, discount, benefits, sort, status }) => ({
        name,
        level,
        growthThreshold,
        discount,
        benefits,
        sort,
        status,
        tenantId,
      })),
    )
    .onConflictDoNothing();

  await executor
    .insert(memberTags)
    .values(
      SEED_MEMBER_TAGS.map(({ name, color, description, sort, status }) => ({
        name,
        color,
        description,
        sort,
        status,
        tenantId,
      })),
    )
    .onConflictDoNothing();

  await executor
    .insert(checkinRules)
    .values(
      [
        { dayNumber: 1, points: 10, experience: 5, remark: '第1天签到' },
        { dayNumber: 2, points: 10, experience: 5, remark: '第2天签到' },
        { dayNumber: 3, points: 15, experience: 8, remark: '第3天签到' },
        { dayNumber: 4, points: 15, experience: 8, remark: '第4天签到' },
        { dayNumber: 5, points: 20, experience: 10, remark: '第5天签到' },
        { dayNumber: 6, points: 20, experience: 10, remark: '第6天签到' },
        { dayNumber: 7, points: 50, experience: 30, remark: '连续7天签到周奖励' },
      ].map((row) => ({ ...row, tenantId })),
    )
    .onConflictDoNothing();

  await executor
    .insert(checkinSettings)
    .values({ tenantId, makeupEnabled: true, makeupCostPoints: 20, makeupMaxDays: 7 })
    .onConflictDoNothing();

  await executor
    .insert(checkinMilestones)
    .values(
      SEED_CHECKIN_MILESTONES.map(({ title, cumulativeDays, rewardType, rewardPoints, couponId, enabled, remark }) => ({
        title,
        cumulativeDays,
        rewardType,
        rewardPoints,
        couponId,
        enabled,
        remark,
        tenantId,
      })),
    )
    .onConflictDoNothing();
}

export async function seedWorkflowDataSourceDefaults(executor: DbExecutor, tenantId: number | null): Promise<void> {
  await executor
    .insert(workflowDataSources)
    .values(
      SEED_WORKFLOW_DATA_SOURCES.map(
        ({ name, method, url, itemsPath, valueField, labelField, keywordParam, status, remark }) => ({
          name,
          method,
          url,
          headersEncrypted: null,
          itemsPath: itemsPath ?? undefined,
          valueField,
          labelField,
          keywordParam: keywordParam ?? undefined,
          status,
          remark: remark ?? undefined,
          tenantId,
        }),
      ),
    )
    .onConflictDoNothing();
}

export async function provisionTenantDefaults(executor: DbExecutor, tenantId: number): Promise<void> {
  await seedMemberConfigDefaults(executor, tenantId);
  await seedWorkflowDataSourceDefaults(executor, tenantId);
}
