import type { CronExpression } from 'cron-parser';
import type { JobDispatchFrequency } from '@zenith/shared/platform';

export const CUSTOM_DISPATCH_FREQUENCY: JobDispatchFrequency = { unit: 'custom', interval: 1 };

// Check the entire cycle, including the gap across an hour or day boundary.
function cycleInterval(values: readonly number[], cycle: number): number | null {
  const step = cycle / values.length;
  return Number.isInteger(step) && values.every((value, index) => index === 0 || value - values[index - 1] === step)
    ? step
    : null;
}

export function getDispatchFrequency({
  minute,
  hour,
  dayOfMonth,
  month,
  dayOfWeek,
}: CronExpression['fields']): JobDispatchFrequency {
  const fullYear = month.values.length === 12;
  const everyDay = fullYear && dayOfMonth.isWildcard && dayOfWeek.isWildcard;
  if (everyDay && hour.values.length === 24) {
    const interval = cycleInterval(minute.values, 60);
    if (interval !== null) return interval === 60 ? { unit: 'hour', interval: 1 } : { unit: 'minute', interval };
  }
  if (minute.values.length !== 1) return CUSTOM_DISPATCH_FREQUENCY;
  if (everyDay) {
    const interval = cycleInterval(hour.values, 24);
    if (interval !== null) return interval === 24 ? { unit: 'day', interval: 1 } : { unit: 'hour', interval };
  }
  if (hour.values.length !== 1) return CUSTOM_DISPATCH_FREQUENCY;
  if (fullYear && dayOfMonth.isWildcard && !dayOfWeek.isWildcard && !dayOfWeek.nthDay && !dayOfWeek.hasLastChar) {
    const weekdays = dayOfWeek.values.length === 5 && dayOfWeek.values.every((day, index) => day === index + 1);
    return { unit: weekdays ? 'weekday' : 'week', interval: 1 };
  }
  const monthly =
    (dayOfMonth.values.length === 1 && dayOfWeek.isWildcard) ||
    (dayOfMonth.isWildcard && (dayOfWeek.nthDay > 0 || (dayOfWeek.hasLastChar && dayOfWeek.values.length === 1)));
  if (monthly && fullYear) return { unit: 'month', interval: 1 };
  if (monthly && month.values.length === 1) return { unit: 'year', interval: 1 };
  return CUSTOM_DISPATCH_FREQUENCY;
}
