import { isRecurrenceRule, schedulerExpression } from '@zenith/shared/platform';
import { parseCronExpression } from '../lazy-cron-parser';
import { getBossOrNull } from './state';

/** 业务定时任务 Cron 的值时区；pg-boss 调度统计与「下次执行 / 漏跑」判断共用。 */
export const CRON_SCHEDULE_TZ = 'Asia/Shanghai';

/** 按精度归一化并用 pg-boss 同源校验；RRULE 需调度器已初始化后走 previewSchedule 校验 */
export function validateCronExpression(expression: string, options?: { precision?: 'minute' | 'second' }): boolean {
  const trimmed = expression.trim();
  if (!trimmed) return false;
  const precision = options?.precision ?? 'minute';
  const normalized = schedulerExpression(trimmed, precision);
  const boss = getBossOrNull();
  if (boss) {
    try {
      boss.previewSchedule(normalized, { tz: CRON_SCHEDULE_TZ, count: 1 });
      return true;
    } catch {
      return false;
    }
  }
  if (isRecurrenceRule(trimmed)) return false;
  try {
    parseCronExpression(normalized, { tz: CRON_SCHEDULE_TZ });
    return true;
  } catch {
    return false;
  }
}

/** 与 pg-boss schedule()/previewSchedule() 同源的未来触发时刻；未初始化时回退 cron-parser 处理普通 Cron。 */
export function previewCronSchedule(
  expression: string,
  options?: { count?: number; from?: Date; precision?: 'minute' | 'second' },
): Date[] {
  const trimmed = expression.trim();
  const precision = options?.precision ?? 'minute';
  const normalized = schedulerExpression(trimmed, precision);
  const count = Math.min(Math.max(options?.count ?? 5, 1), 1000);
  const boss = getBossOrNull();
  if (boss) {
    return boss.previewSchedule(normalized, {
      tz: CRON_SCHEDULE_TZ,
      count,
      ...(options?.from ? { from: options.from } : {}),
    });
  }
  if (isRecurrenceRule(trimmed)) throw new Error('RRULE preview requires initialized scheduler');
  const interval = parseCronExpression(normalized, {
    tz: CRON_SCHEDULE_TZ,
    ...(options?.from ? { currentDate: options.from } : {}),
  });
  const result: Date[] = [];
  for (let i = 0; i < count; i++) result.push(interval.next().toDate());
  return result;
}
