import * as z from 'zod';
import { REPORT_RESOURCE_TYPES } from './types';

export const timezoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine((timezone) => timezone === 'UTC' || Intl.supportedValuesOf('timeZone').includes(timezone), '时区标识无效');

/** 数据集字段（列）定义 */
const REPORT_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export const REPORT_SORT_FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?$/;

const REPORT_FORMULA_RESERVED = new Set(['true', 'false', 'null']);

const REPORT_FORMULA_FUNCTIONS = new Set([
  'round',
  'floor',
  'ceil',
  'abs',
  'min',
  'max',
  'sqrt',
  'pow',
  'concat',
  'upper',
  'lower',
  'trim',
  'length',
  'substr',
  'number',
  'string',
  'coalesce',
  'ifnull',
  'if',
  'now',
]);

export function reportIdentifierSchema(label: string, max = 128) {
  return z
    .string()
    .min(1, `${label}不能为空`)
    .max(max)
    .regex(REPORT_IDENTIFIER_RE, `${label}仅支持字母、数字、下划线，且不能以数字开头`)
    .refine((value) => !value.startsWith('__'), `${label}不能使用 __ 保留前缀`);
}

export function uniqueReportNames(items: Array<{ name: string }>, label: string, ctx: z.RefinementCtx, path: string) {
  const seen = new Set<string>();
  for (const [index, item] of items.entries()) {
    const key = item.name.trim().toLowerCase();
    if (seen.has(key)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [path, index, 'name'],
        message: `${label}名称重复：${item.name}`,
      });
    } else {
      seen.add(key);
    }
  }
}

export function collectFormulaIdentifiers(expression: string): string[] {
  return (expression.match(/[A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5.]*/g) ?? []).filter(
    (token) =>
      !REPORT_FORMULA_RESERVED.has(token.toLowerCase()) &&
      !REPORT_FORMULA_FUNCTIONS.has(token.toLowerCase()) &&
      !token.includes('.'),
  );
}

export const reportResourceTypeSchema = z.enum(REPORT_RESOURCE_TYPES);

export const reportResourceRefSchema = z.object({
  resourceType: reportResourceTypeSchema,
  resourceId: z.number().int().positive(),
});
