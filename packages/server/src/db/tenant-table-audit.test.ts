import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from './schema';
import { dbColumnName } from './types';

/**
 * 全量表租户归属审计门禁：
 * - 有 tenant_id 的表由 rls-baseline.test.ts 校验 RLS；
 * - 没有 tenant_id 的表必须在 tenant-table-audit.json 中明确归类为：
 *   1. tenantChild：通过非审计 FK 可逐级追溯到带 tenant_id 的父表；
 *   2. platformGlobal：平台级全局表，必须写明分组与理由。
 * 新增表未登记、父表路径失效或分类重复都会失败，防止租户关系与 RLS 分类漂移。
 */

interface AuditEdge {
  child: string;
  columns: string[];
  parent: string;
  parentColumns: string[];
}

interface TenantChildEntry {
  tenantTable: string;
  path: string[];
  edges: AuditEdge[];
}

interface PlatformGlobalEntry {
  group: string;
  reason: string;
}

interface AuditManifest {
  description: string;
  tenantChildTables: Record<string, TenantChildEntry>;
  platformGlobalTables: Record<string, PlatformGlobalEntry>;
}

interface RlsClassification {
  strictTenantTables: string[];
  inheritedTenantTables: string[];
  noTenantColumnTables: string[];
}

const root = new URL('../../', import.meta.url);
const baseline = readFileSync(fileURLToPath(new URL('drizzle/0001_baseline.sql', root)), 'utf8');
const manifest = JSON.parse(
  readFileSync(fileURLToPath(new URL('./tenant-table-audit.json', import.meta.url)), 'utf8'),
) as AuditManifest;
const rls = JSON.parse(
  readFileSync(fileURLToPath(new URL('./rls-table-classification.json', import.meta.url)), 'utf8'),
) as RlsClassification;

function parseBaselineTables(): Map<string, string> {
  const tables = new Map<string, string>();
  for (const match of baseline.matchAll(/CREATE TABLE "([^"]+)" \(([\s\S]*?)\n\)(?: PARTITION BY [^;]+)?;/g)) {
    tables.set(match[1], match[2]);
  }
  return tables;
}

function schemaTables(): Map<string, boolean> {
  const tables = new Map<string, boolean>();
  for (const value of Object.values(schema)) {
    if (!value || typeof value !== 'object' || !is(value, PgTable)) continue;
    const config = getTableConfig(value);
    tables.set(
      config.name,
      config.columns.some((column) => dbColumnName(column) === 'tenant_id'),
    );
  }
  return tables;
}

function parseBaselineForeignKeys(): Set<string> {
  const keys = new Set<string>();
  for (const match of baseline.matchAll(
    /ALTER TABLE "([^"]+)" ADD CONSTRAINT "[^"]+" FOREIGN KEY \(([^)]+)\) REFERENCES "public"\."([^"]+)"\(([^)]+)\)/g,
  )) {
    const cols = match[2]
      .split(',')
      .map((c) => c.trim().replace(/^"|"$/g, ''))
      .join(',');
    const refCols = match[4]
      .split(',')
      .map((c) => c.trim().replace(/^"|"$/g, ''))
      .join(',');
    keys.add(`${match[1]}:${cols}->${match[3]}:${refCols}`);
  }
  return keys;
}

const baselineTables = parseBaselineTables();
const baselineFks = parseBaselineForeignKeys();
const metadataTables = schemaTables();
const directTenantTables = new Set(
  [...baselineTables.entries()].filter(([, body]) => /"tenant_id"\s/.test(body)).map(([name]) => name),
);
const noTenantTables = new Set([...baselineTables.keys()].filter((name) => !directTenantTables.has(name)));

describe('全量表租户归属审计', () => {
  it('基线全部表均被直接租户表或审计清单覆盖，且无交叉遗漏', () => {
    expect(new Set(baselineTables.keys())).toEqual(new Set(metadataTables.keys()));
    expect(new Set([...metadataTables.entries()].filter(([, hasTenant]) => hasTenant).map(([name]) => name))).toEqual(
      directTenantTables,
    );

    const childTables = Object.keys(manifest.tenantChildTables);
    const globalTables = Object.keys(manifest.platformGlobalTables);
    expect(new Set([...childTables, ...globalTables]).size).toBe(childTables.length + globalTables.length);
    expect(new Set([...directTenantTables, ...childTables, ...globalTables])).toEqual(new Set(baselineTables.keys()));
    expect(new Set([...childTables, ...globalTables])).toEqual(noTenantTables);
    expect(childTables).toEqual([]);
    expect(directTenantTables.size).toBe(390);
    expect(new Set(rls.noTenantColumnTables)).toEqual(noTenantTables);
    expect(globalTables).toEqual(
      expect.arrayContaining([
        'channel_auto_replies',
        'channel_conversations',
        'channel_menus',
        'channel_message_targets',
        'channel_messages',
        'channel_quick_replies',
        'channel_subscriptions',
      ]),
    );
  });

  it('tenantChild 均提供有效 FK 边并可追溯到带 tenant_id 的根表', () => {
    const problems: string[] = [];
    for (const [table, entry] of Object.entries(manifest.tenantChildTables)) {
      if (entry.path[0] !== table) problems.push(`${table}: path 起点错误`);
      if (!directTenantTables.has(entry.tenantTable)) problems.push(`${table}: tenantTable 无效`);
      if (entry.path[entry.path.length - 1] !== entry.tenantTable) problems.push(`${table}: path 终点错误`);
      if (entry.edges.length !== entry.path.length - 1) problems.push(`${table}: edges 长度错误`);
      for (const [index, edge] of entry.edges.entries()) {
        if (edge.child !== entry.path[index] || edge.parent !== entry.path[index + 1])
          problems.push(`${table}: 第 ${index} 段路径不连续`);
        const key = `${edge.child}:${edge.columns.join(',')}->${edge.parent}:${edge.parentColumns.join(',')}`;
        if (!baselineFks.has(key)) problems.push(`${table}: 基线缺少 FK ${key}`);
      }
      if (entry.path.length < 2) problems.push(`${table}: 路径过短`);
    }
    expect(problems).toEqual([]);
  });

  it('platformGlobal 均登记非空分组与理由', () => {
    const invalid = Object.entries(manifest.platformGlobalTables)
      .filter(([, entry]) => !entry.group.trim() || !entry.reason.trim())
      .map(([name]) => name);
    expect(invalid).toEqual([]);
  });

  it('会员与流程配置归入严格租户表，平台共享配置与账户级偏好分组正确', () => {
    const movedToTenant = [
      'member_levels',
      'member_tags',
      'checkin_rules',
      'checkin_settings',
      'checkin_milestones',
      'workflow_data_sources',
    ];
    for (const table of movedToTenant) {
      expect(manifest.platformGlobalTables[table]).toBeUndefined();
      expect(rls.strictTenantTables).toContain(table);
    }
    for (const table of ['ai_provider_configs', 'ai_http_tools', 'channel_message_templates']) {
      expect(manifest.platformGlobalTables[table]?.group).toBe('platformSharedConfig');
    }
    for (const table of ['notification_preferences', 'notification_recipient_settings']) {
      expect(manifest.platformGlobalTables[table]?.group).toBe('accountScopedPreferences');
    }
  });
});
