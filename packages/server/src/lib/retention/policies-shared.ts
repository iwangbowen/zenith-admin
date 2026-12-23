/** 数据保留策略共享助手：分析租户保留期解析与 CMS 交付过期条件（原 policies.ts 内嵌）。 */
import { db } from '../../db';
import { formatDate } from '../datetime';
import { getSettingsForAllScopes } from '../settings';
import { CMS_STAT_MIN_RETENTION_DAYS } from '@zenith/shared/cms';
import { sql } from 'drizzle-orm';

import type { TenantRetentionDays } from './types';

/** system_settings 中 analytics 模块的租户覆盖，平台行作为未覆盖租户的回退。 */
export async function analyticsRetentionSettings() {
  return getSettingsForAllScopes('analytics');
}

export async function analyticsEventRetention(): Promise<TenantRetentionDays> {
  const settings = await analyticsRetentionSettings();
  return new Map([...settings].map(([tenantId, value]) => [tenantId, value.retentionDays]));
}

export async function analyticsErrorRetention(): Promise<TenantRetentionDays> {
  const settings = await analyticsRetentionSettings();
  return new Map([...settings].map(([tenantId, value]) => [tenantId, value.errorRetentionDays]));
}

/** CMS keeps a complete 90-day previous-year window; other apps retain their tenant policy. */
export async function analyticsEventExpiry(fallbackDays: number) {
  const policies = await analyticsEventRetention();
  const clauses = [...policies].map(
    ([tenantId, days]) =>
      sql`when ${tenantId === null ? sql`tenant_id is null` : sql`tenant_id=${tenantId}`} then ${days}`,
  );
  const configured = sql`(case ${sql.join(clauses, sql` `)} else ${fallbackDays} end)`;
  const days = sql`(case when properties @> '{"cmsSchemaVersion":2,"trustedCms":true}'::jsonb then greatest(${configured},${CMS_STAT_MIN_RETENTION_DAYS}) else ${configured} end)`;
  return sql`${configured}>0 and created_at < now()-make_interval(days=>${days})`;
}
export async function purgeAnalyticsEvents(days: number, batchSize: number): Promise<number> {
  const where = await analyticsEventExpiry(days);
  return db.transaction(async (tx) => {
    const deleted = await tx.execute<{
      id: number;
      tenantId: number | null;
      siteId: number | null;
      createdAt: Date;
    }>(sql`
      delete from public.user_events where id in (select id from public.user_events where ${where} limit ${batchSize} for update skip locked)
      returning id, tenant_id as "tenantId", created_at as "createdAt",case when tenant_id is null and properties @> '{"cmsSchemaVersion":2,"trustedCms":true}'::jsonb
        and properties->>'cmsSiteId' ~ '^[0-9]+$' then (properties->>'cmsSiteId')::int end as "siteId"`);
    const purged = new Map<number, Date>();
    const datesByTenant = new Map<number | null, Set<string>>();
    for (const row of deleted) {
      if (row.siteId && (!purged.has(row.siteId) || row.createdAt > purged.get(row.siteId)!))
        purged.set(row.siteId, row.createdAt);
      let dates = datesByTenant.get(row.tenantId);
      if (!dates) {
        dates = new Set();
        datesByTenant.set(row.tenantId, dates);
      }
      dates.add(formatDate(row.createdAt));
    }
    if (datesByTenant.size) {
      const { invalidateAnalyticsRollupDates } = await import('../../services/analytics/analytics-rollup.service');
      for (const [tenantId, dates] of datesByTenant) await invalidateAnalyticsRollupDates(tx, tenantId, [...dates]);
    }
    if (purged.size) {
      const { syncCmsCollectionState } = await import('../../services/cms/cms-collection-state');
      for (const [siteId, at] of purged) {
        const [site] = await tx.execute<{ id: number }>(
          sql`select id from public.cms_sites where id=${siteId} for key share`,
        );
        if (!site) continue;
        await syncCmsCollectionState(tx, siteId, 'retention');
        await tx.execute(
          sql`update public.cms_collection_states set purged_through=greatest(purged_through,${at.toISOString()}::timestamptz) where site_id=${siteId}`,
        );
      }
    }
    return deleted.length;
  });
}

export async function analyticsReplayRetention(): Promise<TenantRetentionDays> {
  const settings = await analyticsRetentionSettings();
  return new Map([...settings].map(([tenantId, value]) => [tenantId, value.replayRetentionDays]));
}

/** Current delivery evidence and unfinished runs must survive both age cleanup and its preview. */
export function cmsDeliveryRunExpiry(days: number) {
  return sql`r.created_at < now()-make_interval(days=>${days})
    and r.status not in ('activated', 'cache_refreshing', 'checking')
    and not exists (select 1 from cms_delivery_states s where s.latest_run_id = r.id)`;
}
