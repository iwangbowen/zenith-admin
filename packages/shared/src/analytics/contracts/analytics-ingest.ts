import * as z from 'zod';
import { idQuery, paginationQuery, queryBool, queryEnum } from '../../core/api-schemas';
import { ANALYTICS_ENVIRONMENTS, ANALYTICS_EVENT_SOURCES } from '../constants';
import { daysQuery } from './_query';

// ─── 采集接入诊断 ─────────────────────────────────────────────────────────────

export const analyticsIngestSummarySchema = z
  .object({
    received: z.int(),
    inserted: z.int(),
    duplicate: z.int(),
    rejected: z.int(),
    duplicateRate: z.number().meta({ description: 'duplicate / received，百分比' }),
    rejectionRate: z.number().meta({ description: 'rejected / received，百分比' }),
    avgLatencyMs: z.number().nullable().meta({ description: '客户端事件时间到服务端接收的平均延迟' }),
    maxLatencyMs: z.int().nullable(),
    lastReceivedAt: z.string().nullable(),
  })
  .meta({ id: 'AnalyticsIngestSummary' });

export type AnalyticsIngestSummary = z.infer<typeof analyticsIngestSummarySchema>;

export const analyticsIngestDailyRowSchema = z
  .object({
    statDate: z.string(),
    siteId: z.int().nullable(),
    siteName: z.string().nullable(),
    appId: z.string(),
    environment: z.enum(ANALYTICS_ENVIRONMENTS),
    source: z.enum(ANALYTICS_EVENT_SOURCES),
    isTest: z.boolean(),
    received: z.int(),
    inserted: z.int(),
    duplicate: z.int(),
    rejected: z.int(),
    avgLatencyMs: z.number().nullable(),
    maxLatencyMs: z.int().nullable(),
  })
  .meta({ id: 'AnalyticsIngestDailyRow' });

export type AnalyticsIngestDailyRow = z.infer<typeof analyticsIngestDailyRowSchema>;

export const analyticsIngestBreakdownRowSchema = z
  .object({
    siteId: z.int().nullable(),
    siteName: z.string().nullable(),
    appId: z.string(),
    environment: z.enum(ANALYTICS_ENVIRONMENTS),
    received: z.int(),
    inserted: z.int(),
    duplicate: z.int(),
    rejected: z.int(),
    duplicateRate: z.number(),
    rejectionRate: z.number(),
    avgLatencyMs: z.number().nullable(),
    lastReceivedAt: z.string().nullable(),
  })
  .meta({ id: 'AnalyticsIngestBreakdownRow' });

export type AnalyticsIngestBreakdownRow = z.infer<typeof analyticsIngestBreakdownRowSchema>;

export const analyticsIngestRejectionRowSchema = z
  .object({
    reason: z.string(),
    count: z.int(),
    lastSeenAt: z.string().nullable(),
  })
  .meta({ id: 'AnalyticsIngestRejectionRow' });

export type AnalyticsIngestRejectionRow = z.infer<typeof analyticsIngestRejectionRowSchema>;

export const analyticsIngestDiagnosticsSchema = z
  .object({
    summary: analyticsIngestSummarySchema,
    series: z.array(analyticsIngestDailyRowSchema),
    breakdown: z.array(analyticsIngestBreakdownRowSchema),
    rejections: z.array(analyticsIngestRejectionRowSchema),
    startDate: z.string(),
    endDate: z.string(),
  })
  .meta({ id: 'AnalyticsIngestDiagnostics' });

export type AnalyticsIngestDiagnostics = z.infer<typeof analyticsIngestDiagnosticsSchema>;

export const analyticsIngestReceiptItemSchema = z
  .object({
    id: z.int(),
    eventId: z.string(),
    status: z.enum(['duplicate', 'rejected']),
    reason: z.string().nullable(),
    eventName: z.string().nullable(),
    siteId: z.int().nullable(),
    appId: z.string(),
    environment: z.enum(ANALYTICS_ENVIRONMENTS),
    source: z.enum(ANALYTICS_EVENT_SOURCES),
    isTest: z.boolean(),
    clientTimestamp: z.string().nullable(),
    firstReceivedAt: z.string(),
    lastReceivedAt: z.string(),
    attempts: z.int(),
  })
  .meta({ id: 'AnalyticsIngestReceiptItem' });

export type AnalyticsIngestReceiptItem = z.infer<typeof analyticsIngestReceiptItemSchema>;

export const analyticsIngestLookupSchema = z
  .object({
    eventId: z.string(),
    status: z.enum(['accepted', 'duplicate', 'rejected']),
    reason: z.string().nullable(),
    eventName: z.string().nullable(),
    siteId: z.int().nullable(),
    appId: z.string(),
    environment: z.enum(ANALYTICS_ENVIRONMENTS),
    source: z.enum(ANALYTICS_EVENT_SOURCES),
    isTest: z.boolean(),
    receivedAt: z.string(),
    clientTimestamp: z.string().nullable(),
    latencyMs: z.number().nullable(),
    attempts: z.int(),
    sourceTable: z.enum(['events', 'receipts']),
  })
  .meta({ id: 'AnalyticsIngestLookup' });

export type AnalyticsIngestLookup = z.infer<typeof analyticsIngestLookupSchema>;

export const analyticsIngestDiagnosticsQuery = z.object({
  days: daysQuery(90, 7),
  siteId: idQuery('站点 ID'),
  appId: z.string().max(64).optional().meta({ description: '应用标识' }),
  environment: queryEnum(ANALYTICS_ENVIRONMENTS),
  includeTest: queryBool('是否包含测试流量').default(false),
});

export type AnalyticsIngestDiagnosticsQueryInput = z.input<typeof analyticsIngestDiagnosticsQuery>;

export const analyticsIngestReceiptsQuery = paginationQuery.extend({
  status: queryEnum(['duplicate', 'rejected'] as const),
  reason: z.string().max(128).optional(),
  includeTest: queryBool('是否包含测试流量').default(false),
});

export const analyticsIngestLookupParams = z.object({
  eventId: z.uuid(),
});
