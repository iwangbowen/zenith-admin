/**
 * cron-parser 惰性加载入口：表达式校验与下次执行时间按需加载，避免进入启动期模块图。
 */
import { createRequire } from 'node:module';
import type { CronExpression, CronExpressionOptions } from 'cron-parser';

const require = createRequire(import.meta.url);
type CronParserCtor = (typeof import('cron-parser'))['CronExpressionParser'];
let parser: CronParserCtor | null = null;

function loadParser(): CronParserCtor {
  parser ??= (require('cron-parser') as typeof import('cron-parser')).CronExpressionParser;
  return parser;
}

export function parseCronExpression(expression: string, options?: CronExpressionOptions): CronExpression {
  return loadParser().parse(expression, options);
}
