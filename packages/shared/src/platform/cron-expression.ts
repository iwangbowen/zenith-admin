/**
 * 定时任务 Cron 表达式在 pg-boss 侧的归一化。
 *
 * pg-boss 每 30 秒评估一次 schedule，只支持分钟级的 5 段表达式。管理端保存的是带秒位的 6 段表达式，
 * 因此注册到 pg-boss 以及所有「下次执行 / 未按计划执行」的计算都先经这里去掉秒位，保证口径一致。
 */
export function toMinuteCron(expression: string): string {
  const fields = expression.trim().split(/\s+/);
  return fields.length === 6 ? fields.slice(1).join(' ') : fields.join(' ');
}

/** 6 段表达式的秒位不是 0 时，实际触发时刻会落到整分钟；用于在界面上提示 */
export function cronSecondsIgnored(expression: string): boolean {
  const fields = expression.trim().split(/\s+/);
  return fields.length === 6 && fields[0] !== '0';
}

/** pg-boss 通过 FREQ= 或 iCalendar 行前缀识别 RFC 5545 RRULE 表达式 */
export function isRecurrenceRule(expression: string): boolean {
  return expression
    .trim()
    .split(/\r?\n/)
    .some(
      (line) => /^(?:DTSTART|RRULE|RDATE|EXDATE)\s*[;:]/i.test(line.trim()) || /(?:^|[;\s])FREQ=/i.test(line.trim()),
    );
}

/** 按调度精度归一化表达式：分钟级去掉 6 段 Cron 的秒位，秒级与 RRULE 保留原始表达式。 */
export function schedulerExpression(expression: string, precision: 'minute' | 'second' = 'minute'): string {
  const trimmed = expression.trim();
  if (isRecurrenceRule(trimmed)) {
    return trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n');
  }
  return precision === 'second' ? trimmed : toMinuteCron(trimmed);
}
