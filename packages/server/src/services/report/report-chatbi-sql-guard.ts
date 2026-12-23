import * as z from 'zod';
import { HTTPException } from 'hono/http-exception';
import { isChatbiPiiColumn } from '../../lib/report-schema-meta';
import { maskSqlLiteralsAndComments } from '../../lib/report-sql-safety';
import type { ReportChatbiContextSnapshot, ReportMetaColumn } from '@zenith/shared/report';

const SELECT_STAR_RE = /(?<!\()\*(?=\s*(?:,|\)|from\b))/i;

export const SUPPORTED_CHART_TYPES = ['table', 'bar', 'line', 'area', 'pie', 'scatter', 'kpi'] as const;
const structuredOutputSchema = z.strictObject({
  sql: z.string().trim().min(1).max(20_000),
  chart: z
    .object({
      type: z.enum(SUPPORTED_CHART_TYPES),
      title: z.string().trim().min(1).max(128),
      categoryField: z.string().trim().min(1).max(128).optional(),
      valueFields: z.array(z.string().trim().min(1).max(128)).max(20).optional(),
      options: z.record(z.string(), z.unknown()).optional(),
    })
    .nullable(),
  title: z.string().trim().min(1).max(128),
  explanation: z.string().trim().min(1).max(4000),
});

export type StructuredOutput = z.infer<typeof structuredOutputSchema>;

export function parseChatbiStructuredOutput(content: string): StructuredOutput {
  const trimmed = content.trim();
  const jsonText = trimmed.startsWith('```')
    ? trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
    : trimmed;
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new HTTPException(422, { message: 'AI 返回内容不符合 ChatBI 结构化输出协议' });
  }
  const result = structuredOutputSchema.safeParse(parsed);
  if (!result.success) {
    throw new HTTPException(422, { message: 'AI 返回内容缺少有效的 SQL、标题、图表建议或说明' });
  }
  return result.data;
}

/** 数据集 SQL 中实际写到的列名集合（遮蔽字面量/注释后）；SELECT * 时返回 null 表示不收窄 */
export function referencedColumnsOfSql(sqlText: string | null): Set<string> | null {
  if (!sqlText) return null;
  const masked = maskSqlLiteralsAndComments(sqlText);
  if (SELECT_STAR_RE.test(masked)) return null;
  return new Set(masked.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? []);
}

/** 列级最小化：剔除 PII 列；数据集上下文再收窄到 SQL 实际引用列（收窄为空时保留全部非 PII 列） */
export function narrowChatbiColumns(
  columns: ReportMetaColumn[],
  referencedColumns: ReadonlySet<string> | null,
): ReportMetaColumn[] {
  const visible = columns.filter((column) => !isChatbiPiiColumn(column.name));
  if (!referencedColumns) return visible;
  const narrowed = visible.filter((column) => referencedColumns.has(column.name.toLowerCase()));
  return narrowed.length ? narrowed : visible;
}

/** 结果样本落库前递归遮蔽 PII 键（含 JSONB 嵌套对象），避免守卫遗漏时原文入库 */
export function maskChatbiResultValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => maskChatbiResultValue(item));
  if (value && typeof value === 'object' && !(value instanceof Date) && !Buffer.isBuffer(value)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        key,
        isChatbiPiiColumn(key) ? '***' : maskChatbiResultValue(item),
      ]),
    );
  }
  return value;
}

/**
 * ChatBI 生成 SQL 的列级守卫（表级白名单之外）：禁止 SELECT * 展开（会绕过列最小化带出 PII）、
 * 禁止出现 PII 列名、限定引用必须落在冻结上下文列内。提示词约束不是安全边界，本守卫才是。
 */
export function assertChatbiSqlColumns(sqlText: string, snapshot: ReportChatbiContextSnapshot): void {
  // 字符串字面量与注释不是列引用，先遮蔽，避免 WHERE type = 'email' 之类的误杀
  const maskedSql = maskSqlLiteralsAndComments(sqlText);
  if (SELECT_STAR_RE.test(maskedSql)) {
    throw new HTTPException(400, { message: 'ChatBI 不允许 SELECT *，请显式列出所需字段' });
  }
  const identifiers = maskedSql.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? [];
  const piiHit = identifiers.find((word) => isChatbiPiiColumn(word));
  if (piiHit) {
    throw new HTTPException(400, { message: `ChatBI 生成的 SQL 包含敏感字段：${piiHit}` });
  }
  const allowedColumns = new Set(
    snapshot.tables.flatMap((table) => table.columns.map((column) => column.name.toLowerCase())),
  );
  const allowedNames = new Set(snapshot.tables.map((table) => table.name.split('.').at(-1)!.toLowerCase()));
  for (const match of maskedSql.matchAll(/([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)/gi)) {
    const column = match[2]!.toLowerCase();
    if (!allowedColumns.has(column) && !allowedNames.has(column)) {
      throw new HTTPException(400, { message: `ChatBI 生成的 SQL 引用了冻结上下文之外的字段：${match[2]}` });
    }
  }
}
