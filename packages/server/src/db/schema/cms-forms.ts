import { pgTable, varchar, integer, jsonb, uniqueIndex, index } from 'drizzle-orm/pg-core';
import { timestampColumns, idColumn, statusColumn, timestamptz } from './common';
import { auditColumns } from './core';
import type { CmsFormField } from '@zenith/shared/cms';
import { cmsFormCaptchaProviderEnum } from './cms-enums';
import { cmsSites } from './cms-site-models';

// ─── 自定义表单（留言/报名等，前台原生 form POST 提交）──────────────────────────
export const cmsForms = pgTable(
  'cms_forms',
  {
    id: idColumn(),
    siteId: integer()
      .notNull()
      .references(() => cmsSites.id, { onDelete: 'cascade' }),
    /** 前台提交与栏目绑定引用标识 */
    code: varchar({ length: 50 }).notNull(),
    name: varchar({ length: 100 }).notNull(),
    /** 字段定义与服务端验证策略 */
    fields: jsonb().$type<CmsFormField[]>().notNull().default([]),

    successMessage: varchar({ length: 255 }),
    /** 新提交通知邮箱（逗号分隔多个，空 = 不通知） */
    notifyEmail: varchar({ length: 255 }),
    /** 表单级验证码策略；inherit 保持站点开关兼容 */
    captchaProvider: cmsFormCaptchaProviderEnum().notNull().default('inherit'),
    turnstileSiteKey: varchar({ length: 200 }),
    /** write-only；DTO 仅返回掩码 */
    turnstileSecret: varchar({ length: 500 }),
    status: statusColumn(),
    ...auditColumns(),
    ...timestampColumns(),
  },
  (t) => [uniqueIndex('cms_forms_site_code_uq').on(t.siteId, t.code)],
);

export type CmsFormRow = typeof cmsForms.$inferSelect;

export const cmsFormSubmissions = pgTable(
  'cms_form_submissions',
  {
    id: idColumn(),
    formId: integer()
      .notNull()
      .references(() => cmsForms.id, { onDelete: 'cascade' }),
    data: jsonb().$type<Record<string, unknown>>().notNull(),
    ip: varchar({ length: 64 }),
    userAgent: varchar({ length: 255 }),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [index('cms_form_submissions_form_idx').on(t.formId)],
);

export type CmsFormSubmissionRow = typeof cmsFormSubmissions.$inferSelect;

// ─── 敏感词库（全局共享，评论/表单提交拦截或替换）────────────────────────────────
export const cmsSensitiveWords = pgTable('cms_sensitive_words', {
  id: idColumn(),
  word: varchar({ length: 50 }).notNull().unique(),
  /** 非空 = 替换模式；空 = 拦截模式（命中直接拒绝提交） */
  replaceWith: varchar({ length: 50 }),
  status: statusColumn(),
  ...auditColumns(),
  ...timestampColumns(),
});

export type CmsSensitiveWordRow = typeof cmsSensitiveWords.$inferSelect;
