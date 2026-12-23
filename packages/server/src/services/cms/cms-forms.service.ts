import { requireFirstRow } from '../../lib/db-assert';
import type { QueryOutputOf } from '@zenith/shared/core';
import { buildListResult, listRows } from '../../lib/list-query';
import { eq, asc, desc, and, inArray, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { db } from '../../db';
import { cmsForms, cmsFormSubmissions, cmsSiteGenerations } from '../../db/schema';
import type { CmsFormRow, CmsFormSubmissionRow, CmsSiteRow } from '../../db/schema';
import { buildWhere, withPagination, keywordCondition } from '../../lib/where-helpers';
import { cmsGenerationContext } from './cms-generation-context';
import { withCmsPublicGeneration } from './cms-generation-storage.service';
import { acquireCmsSitePublishLock } from './cms-site-publish-lock.service';
import { rethrowPgUniqueViolation } from '../../lib/db-errors';
import { sanitizeUserText } from './cms-sensitive-words.service';
import { assertSiteAccess } from './cms-sites.service';
import { throttleFrontSubmit } from './cms-comments.service';
import { ensureCmsSubmitAllowed } from './cms-submit-guard';
import { sendMail } from '../../lib/email';
import logger from '../../lib/logger';
import { escapeHtml } from '@zenith/shared/core';
import { CMS_SECRET_MASK, cmsFormContract, cmsFormSchema, cmsFormSubmissionSchema } from '@zenith/shared/cms';
import type { CmsFormField, CreateCmsFormInput, UpdateCmsFormInput } from '@zenith/shared/cms';
import { assertCompleteCmsBatch } from './cms-access';
import { ensureCmsSiteExists } from './cms-sites.service';
import {
  canonicalizeCmsResourceContent,
  deleteCmsResourceRefsForOwner,
  syncCmsResourceRefs,
  resolveCmsResourcePayload,
} from './cms-resource-refs.service';
import { validateCmsFormFields } from './cms-form-validation';
import { verifyCmsFormCaptcha } from './cms-form-captcha.service';
import { compileCmsFormPattern } from './cms-form-pattern';
import { refreshCmsPublicConfiguration } from './cms-public-config-refresh.service';
import { pickEntity } from '../../lib/entity-map';
import { assertCmsSubmissionsDeletable, createCmsFeedbackForSubmission } from './cms-feedback.service';
import { enqueueCmsTelemetryConversion } from './cms-telemetry-business';

// ─── 数据映射 ─────────────────────────────────────────────────────────────────
export function mapCmsForm(row: CmsFormRow, submissionCount?: number) {
  return pickEntity(cmsFormSchema, row, {
    fields: row.fields ?? [],
    turnstileSecret: row.turnstileSecret ? CMS_SECRET_MASK : null,
    ...(submissionCount !== undefined ? { submissionCount } : {}),
  });
}

export function mapCmsFormSubmission(row: CmsFormSubmissionRow) {
  return pickEntity(cmsFormSubmissionSchema, row, {
    data: row.data ?? {},
  });
}

export async function ensureCmsFormExists(id: number): Promise<CmsFormRow> {
  return requireFirstRow(db.select().from(cmsForms).where(eq(cmsForms.id, id)).limit(1), '表单不存在');
}

/** 前台渲染/提交：按站点+标识取启用表单 */
export async function getCmsFormByCode(
  siteId: number,
  code: string,
  options?: { forSubmission?: boolean },
): Promise<(CmsFormRow & { generationId: number | null }) | null> {
  return withCmsPublicGeneration(siteId, async () => {
    const [row] = await db
      .select()
      .from(cmsForms)
      .where(and(eq(cmsForms.siteId, siteId), eq(cmsForms.code, code), eq(cmsForms.status, 'enabled')))
      .limit(1);
    if (!row) return null;
    const generation = cmsGenerationContext();
    const result = { ...row, generationId: generation?.generationId ?? null };
    if (generation && !generation.candidate) {
      // Operational status and credentials remain live. The public field definition is frozen.
      const [live] = await db.execute<{ status: string; turnstileSecret: string | null; notifyEmail: string | null }>(
        sql`SELECT status,turnstile_secret AS "turnstileSecret",notify_email AS "notifyEmail" FROM public.cms_forms WHERE id=${row.id} AND site_id=${siteId}`,
      );
      if (live?.status !== 'enabled') return null;
      if (options?.forSubmission)
        return { ...result, turnstileSecret: live.turnstileSecret, notifyEmail: live.notifyEmail };
    }
    return result;
  });
}

// ─── 前台提交 ─────────────────────────────────────────────────────────────────
export interface SubmitFormInput {
  form: CmsFormRow & { generationId: number | null };
  site: CmsSiteRow;
  raw: Record<string, unknown>;
  ip: string;
  userAgent: string | null;
}

/** 前台表单提交：限流 + 名单守卫 + 按字段定义校验 + 敏感词过滤 */
export async function submitCmsForm(input: SubmitFormInput) {
  await throttleFrontSubmit(input.ip);
  const validated = validateCmsFormFields(input.form.fields as CmsFormField[], input.raw);
  // 表单里的联系方式（email/phone/tel 类字段）一并纳入名单主体判定
  const contactValues = ((input.form.fields as CmsFormField[]) ?? [])
    .filter((f) => /email|phone|mobile|tel/i.test(`${f.fieldType ?? ''} ${f.name}`))
    .map((f) => validated[f.name])
    .filter((v): v is string => typeof v === 'string' && !!v.trim());
  await ensureCmsSubmitAllowed([input.ip, ...contactValues], `cms:form:${input.form.id}`);
  await verifyCmsFormCaptcha(input);
  const data: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(validated)) {
    data[name] = value ? await sanitizeUserText(value) : '';
  }
  const row = await db.transaction(async (tx) => {
    await acquireCmsSitePublishLock(tx, input.site.id);
    const [pointer] = await tx
      .select({ id: cmsSiteGenerations.activeGenerationId })
      .from(cmsSiteGenerations)
      .where(eq(cmsSiteGenerations.siteId, input.site.id))
      .limit(1);
    if ((pointer?.id ?? null) !== input.form.generationId)
      throw new HTTPException(409, { message: '表单所在的公开版本已变化，请刷新页面后重新提交' });
    const [live] = await tx.select().from(cmsForms).where(eq(cmsForms.id, input.form.id)).for('update').limit(1);
    if (live?.status !== 'enabled') throw new HTTPException(404, { message: '表单不存在或已停用' });
    if (
      (!input.form.generationId && live.updatedAt.getTime() !== input.form.updatedAt.getTime()) ||
      live.turnstileSecret !== input.form.turnstileSecret
    ) {
      throw new HTTPException(409, { message: '表单配置已变化，请刷新页面后重新提交' });
    }
    const [submission] = await tx
      .insert(cmsFormSubmissions)
      .values({ formId: input.form.id, data, ip: input.ip, userAgent: input.userAgent })
      .returning();
    await createCmsFeedbackForSubmission(tx, input.form, submission);
    await enqueueCmsTelemetryConversion(
      tx,
      input.site.id,
      'form',
      submission.id,
      input.raw._cmsAttribution,
      null,
      `form:${input.form.id}`,
      input.form.name,
    );
    return submission;
  });
  notifyFormSubmission(input.form, data);
  return mapCmsFormSubmission(row);
}

/** 新提交邮件通知（异步 fire-and-forget，不阻塞前台响应） */
function notifyFormSubmission(form: CmsFormRow, data: Record<string, unknown>): void {
  const recipients = (form.notifyEmail ?? '')
    .split(/[,;，；]/)
    .map((s) => s.trim())
    .filter((s) => s.includes('@'));
  if (recipients.length === 0) return;
  const rows = (form.fields ?? [])
    .map(
      (f) =>
        `<tr><td style="padding:4px 16px 4px 0;color:#595959">${escapeHtml(f.label)}</td><td style="padding:4px 0">${escapeHtml(String(data[f.name] ?? ''))}</td></tr>`,
    )
    .join('');
  const html = `<h3 style="margin:0 0 12px">表单「${escapeHtml(form.name)}」收到新提交</h3><table>${rows}</table>`;
  void Promise.allSettled(recipients.map((to) => sendMail(to, `【表单通知】${form.name} 收到新提交`, html))).then(
    (results) => {
      const failed = results.filter((r) => r.status === 'rejected').length;
      if (failed > 0) logger.warn(`[CMS] 表单 ${form.code} 提交通知邮件 ${failed}/${recipients.length} 发送失败`);
    },
  );
}

// ─── 表单 CRUD ────────────────────────────────────────────────────────────────
export async function listCmsForms(q: QueryOutputOf<typeof cmsFormContract.list>) {
  await ensureCmsSiteExists(q.siteId);
  await assertSiteAccess(q.siteId);
  const where = buildWhere(eq(cmsForms.siteId, q.siteId), keywordCondition(q.keyword, [cmsForms.name]));
  // 提交数按表单分组后 LEFT JOIN（sql`` 裸列名不带表限定，禁止模板内跨表比较）
  const submissionCounts = db
    .select({ formId: cmsFormSubmissions.formId, cnt: sql<number>`count(*)::int`.as('cnt') })
    .from(cmsFormSubmissions)
    .groupBy(cmsFormSubmissions.formId)
    .as('submission_counts');
  return buildListResult({
    page: q.page,
    pageSize: q.pageSize,
    count: () => db.$count(cmsForms, where),
    rows: async () => {
      const rows = await withPagination(
        db
          .select({
            form: cmsForms,
            submissionCount: sql<number>`coalesce(${submissionCounts.cnt}, 0)`,
          })
          .from(cmsForms)
          .leftJoin(submissionCounts, eq(submissionCounts.formId, cmsForms.id))
          .where(where)
          .orderBy(asc(cmsForms.id))
          .$dynamic(),
        q.page,
        q.pageSize,
      );
      return resolveCmsResourcePayload(
        rows.map((r) => mapCmsForm(r.form, r.submissionCount)),
        q.siteId,
      );
    },
  });
}

export type FormFieldInput = {
  name: string;
  label: string;
  fieldType?: CmsFormField['fieldType'];
  required?: boolean;
  options?: { label: string; value: string }[] | null;
  minLength?: number | null;
  maxLength?: number | null;
  pattern?: string | null;
  min?: number | null;
  max?: number | null;
  errorMessage?: string | null;
};

/** zod input 的可选默认值 → DB 非空结构 */
export function normalizeCmsFormFields(fields: FormFieldInput[] | undefined) {
  return (fields ?? []).map((field) => {
    const pattern = field.pattern?.trim() || null;
    if (pattern) {
      try {
        compileCmsFormPattern(pattern);
      } catch {
        throw new HTTPException(400, { message: `字段「${field.label}」不是有效的 RE2-compatible 规则` });
      }
    }
    return {
      name: field.name,
      label: field.label,
      fieldType: field.fieldType ?? 'text',
      required: field.required ?? false,
      options: field.options ?? null,
      minLength: field.minLength ?? null,
      maxLength: field.maxLength ?? null,
      pattern,
      min: field.min ?? null,
      max: field.max ?? null,
      errorMessage: field.errorMessage?.trim() || null,
    };
  });
}

function mergeTurnstileSecret(current: string | null, incoming: string | null | undefined): string | null {
  if (incoming === undefined || incoming === '' || incoming === CMS_SECRET_MASK) return current;
  return incoming;
}

function assertCaptchaConfig(input: {
  captchaProvider: CmsFormRow['captchaProvider'];
  turnstileSiteKey: string | null;
  turnstileSecret: string | null;
}) {
  if (input.captchaProvider === 'turnstile' && (!input.turnstileSiteKey?.trim() || !input.turnstileSecret?.trim())) {
    throw new HTTPException(400, { message: 'Turnstile 必须同时配置 Site Key 和服务端 Secret' });
  }
}

export async function createCmsForm(data: CreateCmsFormInput) {
  await ensureCmsSiteExists(data.siteId);
  await assertSiteAccess(data.siteId);
  const turnstileSecret = mergeTurnstileSecret(null, data.turnstileSecret);
  assertCaptchaConfig({
    captchaProvider: data.captchaProvider ?? 'inherit',
    turnstileSiteKey: data.turnstileSiteKey ?? null,
    turnstileSecret,
  });
  try {
    const row = await db.transaction(async (tx) => {
      await acquireCmsSitePublishLock(tx, data.siteId);
      const [created] = await tx
        .insert(cmsForms)
        .values({
          ...data,
          fields: await canonicalizeCmsResourceContent(tx, data.siteId, normalizeCmsFormFields(data.fields)),
          turnstileSecret,
        })
        .returning();
      await syncCmsResourceRefs(tx, 'form', created.id, created.siteId, created);
      return created;
    });
    await refreshCmsPublicConfiguration(row.siteId, '表单创建', `form:${row.id}:${row.updatedAt.getTime()}`);
    return resolveCmsResourcePayload(mapCmsForm(row), row.siteId);
  } catch (err) {
    rethrowPgUniqueViolation(err, '同站点下表单标识已存在');
  }
}

export async function updateCmsForm(id: number, data: UpdateCmsFormInput) {
  const current = await ensureCmsFormExists(id);
  await assertSiteAccess(current.siteId);
  const { fields, turnstileSecret: incomingSecret, ...rest } = data;
  const turnstileSecret = mergeTurnstileSecret(current.turnstileSecret, incomingSecret);
  assertCaptchaConfig({
    captchaProvider: rest.captchaProvider ?? current.captchaProvider,
    turnstileSiteKey: rest.turnstileSiteKey === undefined ? current.turnstileSiteKey : rest.turnstileSiteKey,
    turnstileSecret,
  });
  try {
    const row = await db.transaction(async (tx) => {
      await acquireCmsSitePublishLock(tx, current.siteId);
      const [updated] = await tx
        .update(cmsForms)
        .set({
          ...rest,
          ...(fields !== undefined
            ? { fields: await canonicalizeCmsResourceContent(tx, current.siteId, normalizeCmsFormFields(fields)) }
            : {}),
          ...(incomingSecret !== undefined ? { turnstileSecret } : {}),
        })
        .where(eq(cmsForms.id, id))
        .returning();
      await syncCmsResourceRefs(tx, 'form', updated.id, updated.siteId, updated);
      return updated;
    });
    await refreshCmsPublicConfiguration(row.siteId, '表单更新', `form:${row.id}:${row.updatedAt.getTime()}`);
    return resolveCmsResourcePayload(mapCmsForm(row), row.siteId);
  } catch (err) {
    rethrowPgUniqueViolation(err, '同站点下表单标识已存在');
  }
}

export async function deleteCmsForm(id: number) {
  const current = await ensureCmsFormExists(id);
  await assertSiteAccess(current.siteId);
  await assertCmsSubmissionsDeletable(id);
  await db.transaction(async (tx) => {
    await acquireCmsSitePublishLock(tx, current.siteId);
    await tx.delete(cmsForms).where(eq(cmsForms.id, id));
    await deleteCmsResourceRefsForOwner(tx, 'form', [id], current.siteId);
  });
  await refreshCmsPublicConfiguration(current.siteId, '表单删除', `form:${current.id}:deleted:${Date.now()}`);
}

// ─── 提交数据管理 ─────────────────────────────────────────────────────────────
export async function listCmsFormSubmissions(formId: number, page: number, pageSize: number) {
  const form = await ensureCmsFormExists(formId);
  await assertSiteAccess(form.siteId);
  const where = eq(cmsFormSubmissions.formId, formId);
  return listRows({
    page,
    pageSize,
    table: cmsFormSubmissions,
    where,
    orderBy: [desc(cmsFormSubmissions.id)],
    map: mapCmsFormSubmission,
  });
}

export async function deleteCmsFormSubmissions(formId: number, ids: number[]) {
  const form = await ensureCmsFormExists(formId);
  await assertSiteAccess(form.siteId);
  if (ids.length === 0) return;
  await assertCmsSubmissionsDeletable(formId, ids);
  const rows = await db
    .select({ id: cmsFormSubmissions.id })
    .from(cmsFormSubmissions)
    .where(and(eq(cmsFormSubmissions.formId, formId), inArray(cmsFormSubmissions.id, ids)));
  assertCompleteCmsBatch(
    ids,
    rows.map((row) => row.id),
    '表单提交',
  );
  await db
    .delete(cmsFormSubmissions)
    .where(and(eq(cmsFormSubmissions.formId, formId), inArray(cmsFormSubmissions.id, ids)));
}
