import { describe, expect, it } from 'vitest';
import { cronSecondsIgnored, isRecurrenceRule, schedulerExpression, toMinuteCron } from './cron-expression';

describe('toMinuteCron', () => {
  it('drops the seconds field of a 6-field expression', () => {
    expect(toMinuteCron('30 * * * * *')).toBe('* * * * *');
    expect(toMinuteCron('0 */5 * * * *')).toBe('*/5 * * * *');
    expect(toMinuteCron('0 0 2 * * 1-5')).toBe('0 2 * * 1-5');
  });

  it('keeps a 5-field expression unchanged and normalizes whitespace', () => {
    expect(toMinuteCron('*/5 * * * *')).toBe('*/5 * * * *');
    expect(toMinuteCron('  0   3 * * *  ')).toBe('0 3 * * *');
  });

  it('passes other shapes through for the validator to reject', () => {
    expect(toMinuteCron('* *')).toBe('* *');
  });
});

describe('cronSecondsIgnored', () => {
  it('flags 6-field expressions whose seconds field is not 0', () => {
    expect(cronSecondsIgnored('30 * * * * *')).toBe(true);
    expect(cronSecondsIgnored('*/15 * * * * *')).toBe(true);
    expect(cronSecondsIgnored('0 */5 * * * *')).toBe(false);
  });

  it('never flags 5-field expressions', () => {
    expect(cronSecondsIgnored('*/5 * * * *')).toBe(false);
    expect(cronSecondsIgnored('30 * * * *')).toBe(false);
  });
});

describe('schedulerExpression / isRecurrenceRule', () => {
  it('recognizes RFC 5545 rules and preserves them across precisions', () => {
    const rule = 'DTSTART:20260101T000000Z\nRRULE:FREQ=MONTHLY;BYDAY=-1FR;BYHOUR=17';
    expect(isRecurrenceRule(rule)).toBe(true);
    expect(isRecurrenceRule('FREQ=WEEKLY;BYDAY=MO,WE;BYHOUR=9')).toBe(true);
    expect(isRecurrenceRule('0 9 * * 1')).toBe(false);
    expect(schedulerExpression(rule, 'minute')).toBe(rule);
    expect(schedulerExpression('  FREQ=DAILY;BYHOUR=3  ', 'second')).toBe('FREQ=DAILY;BYHOUR=3');
  });

  it('keeps the seconds field only for second precision', () => {
    expect(schedulerExpression('*/10 * * * * *', 'minute')).toBe('* * * * *');
    expect(schedulerExpression('*/10 * * * * *', 'second')).toBe('*/10 * * * * *');
  });
});
