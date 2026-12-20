import { expect, it } from 'vitest';
import { toMinuteCron } from '@zenith/shared/platform';
import { parseCronExpression } from '../../lib/lazy-cron-parser';
import { getDispatchFrequency } from './job-dispatch-frequency';

it.each([
  ['* * * * *', 'minute', 1],
  ['30 */5 * * * *', 'minute', 5],
  ['0-59/5 * * * *', 'minute', 5],
  ['15 * * * *', 'hour', 1],
  ['15 */2 * * *', 'hour', 2],
  ['15 2 * * *', 'day', 1],
  ['0 9 * * MON-FRI', 'weekday', 1],
  ['0 9 * * MON', 'week', 1],
  ['0 9 1 * *', 'month', 1],
  ['0 9 * * MON#2', 'month', 1],
  ['0 9 1 JAN *', 'year', 1],
  ['*/7 * * * *', 'custom', 1],
  ['*/5 9-17 * * MON-FRI', 'custom', 1],
])('classifies %s using the scheduler’s minute-level expression', (expression, unit, interval) => {
  const cron = parseCronExpression(toMinuteCron(expression), { tz: 'Asia/Shanghai' });
  expect(getDispatchFrequency(cron.fields)).toEqual({ unit, interval });
});
