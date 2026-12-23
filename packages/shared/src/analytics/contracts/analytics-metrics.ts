import * as z from 'zod';
import { analyticsMetricDefinitionSchema } from '../validation';

export const analyticsMetricSeriesPointSchema = z
  .object({
    date: z.string(),
    value: z.number().nullable(),
    sampleCount: z.int(),
  })
  .meta({ id: 'AnalyticsMetricSeriesPoint' });

export const analyticsMetricResultSchema = z
  .object({
    definition: analyticsMetricDefinitionSchema,
    value: z.number().nullable().meta({ description: '所选区间整体指标值；分母为 0 时为 null' }),
    sampleCount: z.int().meta({ description: '参与计算的事件数（比率指标为分母事件数）' }),
    series: z.array(analyticsMetricSeriesPointSchema),
    days: z.int(),
    startDate: z.string(),
    endDate: z.string(),
  })
  .meta({ id: 'AnalyticsMetricResult' });

export type AnalyticsMetricResult = z.infer<typeof analyticsMetricResultSchema>;
