import { describe, expect, it } from 'vitest';
import {
  createReportAlertSchema,
  createReportSubscriptionSchema,
  reportCommentListQuerySchema,
  reportVersionDiffQuerySchema,
  updateReportAlertSchema,
  updateReportSubscriptionSchema,
} from './validation';

describe('report query contracts', () => {
  it('coerces URL pagination values for comments', () => {
    expect(reportCommentListQuerySchema.parse({ page: '2', pageSize: '20' })).toMatchObject({ page: 2, pageSize: 20 });
  });

  it('coerces version diff query values from URL strings', () => {
    expect(reportVersionDiffQuerySchema.parse({ left: '0', right: '3' })).toEqual({ left: 0, right: 3 });
  });
});

describe('report delivery schemas reject unknown fields', () => {
  const subscription = {
    dashboardId: 4,
    cron: '0 0 9 * * *',
    timezone: 'Asia/Shanghai',
    channels: ['inApp'] as const,
  };
  const alert = {
    name: '阈值预警',
    datasetId: 6,
    aggregate: 'count' as const,
    op: 'gt' as const,
    threshold: 1,
    channels: ['inApp'] as const,
  };

  function unrecognized(
    result: { success: true } | { success: false; error: { issues: Array<{ code: string }> } },
  ): boolean {
    return !result.success && result.error.issues.some((issue) => issue.code === 'unrecognized_keys');
  }

  it('rejects unknown fields on create payloads', () => {
    expect(unrecognized(createReportSubscriptionSchema.safeParse({ ...subscription, cronExpression: 'x' }))).toBe(true);
    expect(unrecognized(createReportAlertSchema.safeParse({ ...alert, cronExpression: 'x' }))).toBe(true);
  });

  it('rejects unknown fields on partial update payloads', () => {
    expect(unrecognized(updateReportSubscriptionSchema.safeParse({ cronExpression: 'x' }))).toBe(true);
    expect(unrecognized(updateReportAlertSchema.safeParse({ cronExpression: 'x' }))).toBe(true);
    expect(updateReportSubscriptionSchema.safeParse({ enabled: false }).success).toBe(true);
  });
});
