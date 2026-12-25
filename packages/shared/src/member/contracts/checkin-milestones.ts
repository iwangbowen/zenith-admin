import * as z from 'zod';
import { idParam } from '../../core/api-schemas';
import { defineContract, op } from '../../core/contract';
import { CHECKIN_MILESTONE_REWARD_TYPES } from '../constants';
import { createCheckinMilestoneSchema, updateCheckinMilestoneSchema } from '../validation';

// ─── 实体 ────────────────────────────────────────────────────────────────────

/** 累计签到天数达标奖励 */
export const checkinMilestoneSchema = z
  .object({
    id: z.int(),
    title: z.string(),
    cumulativeDays: z.int(),
    rewardType: z.enum(CHECKIN_MILESTONE_REWARD_TYPES),
    rewardPoints: z.int(),
    couponId: z.int().nullable(),
    couponName: z.string().nullable(),
    enabled: z.boolean(),
    remark: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({ id: 'CheckinMilestone' });

export type CheckinMilestone = z.infer<typeof checkinMilestoneSchema>;

// ─── 契约（后台） ────────────────────────────────────────────────────────────

export const checkinMilestoneContract = defineContract(
  '/api/checkin-milestones',
  {
    list: op.get('/', {
      access: { permission: 'member:checkin:milestone:list' },
      response: z.array(checkinMilestoneSchema),
      summary: '签到里程碑列表',
    }),
    create: op.post('/', {
      command: {
        type: 'member.checkin-milestone.create',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'member:checkin:milestone:create' },
      audit: '创建签到里程碑',
      body: createCheckinMilestoneSchema,
      response: checkinMilestoneSchema,
      summary: '创建签到里程碑',
    }),
    update: op.put('/{id}', {
      command: {
        type: 'member.checkin-milestone.update',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'member:checkin:milestone:update' },
      audit: '更新签到里程碑',
      params: idParam,
      body: updateCheckinMilestoneSchema,
      response: checkinMilestoneSchema,
      summary: '更新签到里程碑',
    }),
    remove: op.delete('/{id}', {
      command: {
        type: 'member.checkin-milestone.remove',
        execution: 'sync',
        idempotency: 'required',
        maxExecutionMs: 2000,
      },
      access: { permission: 'member:checkin:milestone:delete' },
      audit: '删除签到里程碑',
      params: idParam,
      summary: '删除签到里程碑',
    }),
  },
  { auditModule: '会员签到', tags: ['会员签到'] },
);
