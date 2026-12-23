import * as z from 'zod';
import { cmsAttributionContextSchema } from './operations-validation';
import { partialForUpdate } from '../core/validation';
import {
  CMS_INTERACTION_CHOICE_QUESTION_TYPES,
  CMS_INTERACTION_CONDITION_OPS,
  CMS_INTERACTION_OTHER_VALUE,
  CMS_INTERACTION_QUESTION_TYPES,
  CMS_INTERACTION_RATING_MAX_LIMIT,
} from './constants';
import { cmsSlugRegex } from './validation-shared';

// ─── CMS Stage 4：统一互动问卷 ────────────────────────────────────────────────
export const cmsInteractionOptionSchema = z.strictObject({
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/, '选项 id 仅支持字母、数字、下划线和中划线'),
  label: z.string().trim().min(1).max(100),
  value: z.string().trim().min(1).max(100),
});

export const cmsInteractionMatrixRowSchema = z.strictObject({
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/, '矩阵行 id 仅支持字母、数字、下划线和中划线'),
  label: z.string().trim().min(1).max(100),
});

export const cmsInteractionVisibleWhenSchema = z.strictObject({
  questionIndex: z.number().int().min(0).max(99),
  op: z.enum(CMS_INTERACTION_CONDITION_OPS).default('any'),
  values: z.array(z.string().trim().min(1).max(100)).min(1).max(50),
});

export const cmsInteractionQuestionSchema = z.strictObject({
  id: z.number().int().positive().optional(),
  label: z.string().min(1, '题目不能为空').max(200),
  type: z.enum(CMS_INTERACTION_QUESTION_TYPES).default('single'),
  required: z.boolean().default(true),
  options: z.array(cmsInteractionOptionSchema).max(50).default([]),
  minChoices: z.number().int().min(0).max(50).default(1),
  maxChoices: z.number().int().min(1).max(50).default(1),
  sort: z.number().int().default(0),
  allowOther: z.boolean().default(false),
  otherLabel: z.string().trim().max(50).nullable().optional(),
  ratingMax: z.number().int().min(2).max(CMS_INTERACTION_RATING_MAX_LIMIT).default(5),
  matrixRows: z.array(cmsInteractionMatrixRowSchema).max(30).default([]),
  pageNo: z.number().int().min(1).max(50).default(1),
  visibleWhen: cmsInteractionVisibleWhenSchema.nullable().optional(),
});

const cmsInteractionBaseSchema = z.object({
  siteId: z.number().int().positive(),
  /** 访问标识：留空时服务端按标题自动生成（更新时 omit，不可变更） */
  code: z.union([z.string().max(50).regex(cmsSlugRegex, '标识仅支持小写字母、数字、中划线'), z.literal('')]).optional(),
  kind: z.enum(['survey', 'poll']).default('survey'),
  title: z.string().min(1, '标题不能为空').max(200),
  description: z.string().max(2000).nullable().optional(),
  status: z.enum(['draft', 'published', 'closed']).default('draft'),
  participantScope: z.enum(['anonymous', 'member']).default('anonymous'),
  repeatPolicy: z.enum(['once_per_member', 'once_per_ip', 'multiple']).default('once_per_ip'),
  resultVisibility: z.enum(['always', 'after_submit', 'after_close', 'hidden']).default('after_submit'),
  captchaPolicy: z.enum(['inherit', 'none', 'math', 'turnstile']).default('inherit'),
  turnstileSiteKey: z.string().trim().max(200).nullable().optional(),
  turnstileSecret: z.string().trim().max(500).nullable().optional(),
  thankYouMessage: z.string().trim().min(1).max(500).default('感谢您的参与！'),
  startAt: z.string().nullable().optional(),
  endAt: z.string().nullable().optional(),
  questions: z.array(cmsInteractionQuestionSchema).min(1, '至少配置一道题目').max(100),
});

function validateCmsInteractionDefinition(value: z.infer<typeof cmsInteractionBaseSchema>, ctx: z.RefinementCtx) {
  if (value.repeatPolicy === 'once_per_member' && value.participantScope !== 'member') {
    ctx.addIssue({ code: 'custom', path: ['repeatPolicy'], message: '每位会员一次仅适用于仅会员参与' });
  }
  if (value.startAt && value.endAt && value.startAt > value.endAt) {
    ctx.addIssue({ code: 'custom', path: ['endAt'], message: '结束时间不能早于开始时间' });
  }
  if (value.captchaPolicy === 'turnstile') {
    if (!value.turnstileSiteKey?.trim()) {
      ctx.addIssue({ code: 'custom', path: ['turnstileSiteKey'], message: 'Turnstile Site Key 不能为空' });
    }
    if (!value.turnstileSecret?.trim()) {
      ctx.addIssue({ code: 'custom', path: ['turnstileSecret'], message: 'Turnstile Secret Key 不能为空' });
    }
  }
  if (value.kind === 'poll' && value.questions.length !== 1) {
    ctx.addIssue({ code: 'custom', path: ['questions'], message: '投票必须且只能包含一道选择题' });
  }
  value.questions.forEach((question, index) => {
    const isChoice = (CMS_INTERACTION_CHOICE_QUESTION_TYPES as readonly string[]).includes(question.type);
    if (value.kind === 'poll' && question.type !== 'single' && question.type !== 'multiple') {
      ctx.addIssue({ code: 'custom', path: ['questions', index, 'type'], message: '投票只支持单选或多选题' });
    }
    if (!isChoice && question.options.length > 0) {
      ctx.addIssue({ code: 'custom', path: ['questions', index, 'options'], message: '该题型不能配置选项' });
    }
    if (isChoice && question.options.length < 2) {
      ctx.addIssue({ code: 'custom', path: ['questions', index, 'options'], message: '选择题至少配置两个选项' });
    }
    if (question.type === 'single' && (question.minChoices > 1 || question.maxChoices > 1)) {
      ctx.addIssue({ code: 'custom', path: ['questions', index, 'maxChoices'], message: '单选题只能选择一项' });
    }
    if (
      question.type === 'multiple' &&
      (question.minChoices > question.maxChoices || question.maxChoices > question.options.length)
    ) {
      ctx.addIssue({ code: 'custom', path: ['questions', index, 'maxChoices'], message: '选择数量范围无效' });
    }
    if (question.type === 'matrix' && question.matrixRows.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['questions', index, 'matrixRows'], message: '矩阵题至少配置一行' });
    }
    if (question.type !== 'matrix' && question.matrixRows.length > 0) {
      ctx.addIssue({ code: 'custom', path: ['questions', index, 'matrixRows'], message: '仅矩阵题可配置行' });
    }
    if (question.allowOther && question.type !== 'single' && question.type !== 'multiple') {
      ctx.addIssue({
        code: 'custom',
        path: ['questions', index, 'allowOther'],
        message: '仅单选/多选题支持「其他」填空',
      });
    }
    const optionIds = new Set(question.options.map((option) => option.id));
    const optionValues = new Set(question.options.map((option) => option.value));
    if (optionIds.size !== question.options.length || optionValues.size !== question.options.length) {
      ctx.addIssue({ code: 'custom', path: ['questions', index, 'options'], message: '选项 id 与 value 必须唯一' });
    }
    if (question.options.some((option) => option.value.startsWith(CMS_INTERACTION_OTHER_VALUE))) {
      ctx.addIssue({
        code: 'custom',
        path: ['questions', index, 'options'],
        message: `选项 value 不能以 ${CMS_INTERACTION_OTHER_VALUE} 开头`,
      });
    }
    const rowIds = new Set(question.matrixRows.map((row) => row.id));
    if (rowIds.size !== question.matrixRows.length) {
      ctx.addIssue({ code: 'custom', path: ['questions', index, 'matrixRows'], message: '矩阵行 id 必须唯一' });
    }
    if (question.visibleWhen) {
      // 条件只能依赖排在前面的题目，避免循环依赖与前台渲染顺序问题
      if (question.visibleWhen.questionIndex >= index) {
        ctx.addIssue({
          code: 'custom',
          path: ['questions', index, 'visibleWhen'],
          message: '条件显示只能依赖排在前面的题目',
        });
      } else {
        const source = value.questions[question.visibleWhen.questionIndex];
        if (source && source.type !== 'single' && source.type !== 'multiple') {
          ctx.addIssue({
            code: 'custom',
            path: ['questions', index, 'visibleWhen'],
            message: '条件显示只能依赖单选或多选题',
          });
        }
      }
    }
    if (question.pageNo > 1 && value.kind === 'poll') {
      ctx.addIssue({ code: 'custom', path: ['questions', index, 'pageNo'], message: '投票不支持分页' });
    }
  });
  // 页码必须从 1 开始且连续，避免出现空白页
  const pages = [...new Set(value.questions.map((question) => question.pageNo))].sort((a, b) => a - b);
  if (pages.length > 0 && pages.some((page, index) => page !== index + 1)) {
    ctx.addIssue({ code: 'custom', path: ['questions'], message: '分页页码必须从 1 开始且连续' });
  }
}

export const createCmsInteractionSchema = cmsInteractionBaseSchema.superRefine(validateCmsInteractionDefinition);

export const updateCmsInteractionSchema = partialForUpdate(cmsInteractionBaseSchema).omit({ siteId: true, code: true });

/** 前台统一答卷提交：key = 题目 id 字符串。 */
export const submitCmsInteractionSchema = z.object({
  attribution: cmsAttributionContextSchema.optional(),
  // 数组项需容纳 `rowId::optionValue`（矩阵）与 `__other__:自由文本`（其他填空）
  answers: z.record(z.string(), z.union([z.string().max(2000), z.array(z.string().max(300)).max(50)])),
  captchaId: z.string().max(128).optional(),
  captchaAnswer: z.string().max(32).optional(),
  turnstileToken: z.string().max(4096).optional(),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const batchCmsInteractionStatusSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(1000),
  status: z.enum(['published', 'closed']),
});

// ─── CMS Stage 4：会员订阅 ────────────────────────────────────────────────────
export const cmsSubscriptionSubjectSchema = z
  .object({
    siteId: z.number().int().positive(),
    subjectType: z.enum(['site', 'channel', 'author']),
    subjectId: z.number().int().positive().nullable().optional(),
    subjectKey: z.string().trim().max(255).nullable().optional(),
    notificationEnabled: z.boolean().default(true),
    attribution: cmsAttributionContextSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.subjectType === 'site' || value.subjectType === 'channel') && !value.subjectId) {
      ctx.addIssue({ code: 'custom', path: ['subjectId'], message: '站点/栏目订阅必须指定对象 ID' });
    }
    if (value.subjectType === 'author' && !value.subjectKey?.trim()) {
      ctx.addIssue({ code: 'custom', path: ['subjectKey'], message: '作者订阅必须指定作者名称' });
    }
  });

export const updateCmsSubscriptionSchema = z.object({
  notificationEnabled: z.boolean(),
});

export type CmsInteractionOptionInput = z.input<typeof cmsInteractionOptionSchema>;

export type CmsInteractionQuestionInput = z.input<typeof cmsInteractionQuestionSchema>;

export type CreateCmsInteractionInput = z.input<typeof createCmsInteractionSchema>;

export type UpdateCmsInteractionInput = z.input<typeof updateCmsInteractionSchema>;

export type SubmitCmsInteractionInput = z.input<typeof submitCmsInteractionSchema>;

export type BatchCmsInteractionStatusInput = z.input<typeof batchCmsInteractionStatusSchema>;

export type CmsSubscriptionSubjectInput = z.input<typeof cmsSubscriptionSubjectSchema>;

export type UpdateCmsSubscriptionInput = z.input<typeof updateCmsSubscriptionSchema>;
