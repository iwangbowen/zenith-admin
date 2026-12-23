/**
 * 数据保留策略：后台读写与手动执行。
 *
 * 策略清单由 `lib/retention/policies.ts` 以代码声明为准，本服务只负责
 * 运行期配置的读写与手动触发，不承载删除逻辑本身。
 */
import { eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { QueryOutputOf } from '@zenith/shared/core';
import {
  retentionPolicyContract,
  type RetentionPolicy,
  type RetentionPolicyRows,
  type RetentionPreview,
  type UpdateRetentionPolicyInput,
} from '@zenith/shared/ops';
import { db } from '../../db';
import { retentionPolicies } from '../../db/schema';
import { findPolicy, listRetentionPolicies, previewPolicy, runPolicy } from '../../lib/retention';
import { getTableRows, getTableStructure } from './db-admin.service';

/** 保留策略目标表所在 schema（策略声明只保存物理表名）。 */
const RETENTION_TABLE_SCHEMA = 'public';

function ensurePolicy(key: string) {
  const policy = findPolicy(key);
  if (!policy) throw new HTTPException(404, { message: '保留策略不存在' });
  return policy;
}

export async function listPolicies(): Promise<RetentionPolicy[]> {
  return listRetentionPolicies();
}

export async function updatePolicy(key: string, input: UpdateRetentionPolicyInput): Promise<RetentionPolicy> {
  ensurePolicy(key);
  await db
    .update(retentionPolicies)
    .set({
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      ...(input.retentionDays === undefined ? {} : { retentionDays: input.retentionDays }),
      ...(input.batchSize === undefined ? {} : { batchSize: input.batchSize }),
    })
    .where(eq(retentionPolicies.policyKey, key));
  const list = await listRetentionPolicies();
  return list.find((item) => item.key === key)!;
}

export async function previewPolicyPending(key: string): Promise<RetentionPreview> {
  ensurePolicy(key);
  return previewPolicy(key);
}

/**
 * 策略目标表只读预览。
 *
 * 表名只从服务端策略声明解析，不接受客户端传入，避免把「保留策略查看权限」
 * 扩大成任意表浏览能力；排序缺省使用策略的裁剪时间列倒序。
 */
export async function listPolicyRows(
  key: string,
  query: QueryOutputOf<typeof retentionPolicyContract.rows>,
): Promise<RetentionPolicyRows> {
  const policy = ensurePolicy(key);
  const orderBy = query.orderBy?.trim() || policy.timeColumn;
  const search = query.search?.trim();
  const [structure, { rowVersions: _rowVersions, ...rows }] = await Promise.all([
    getTableStructure(RETENTION_TABLE_SCHEMA, policy.tableName),
    getTableRows(RETENTION_TABLE_SCHEMA, policy.tableName, {
      page: query.page,
      pageSize: query.pageSize,
      orderBy,
      orderDir: query.orderDir ?? 'desc',
      ...(search ? { search } : {}),
    }),
  ]);
  return {
    key,
    tableName: policy.tableName,
    timeColumn: policy.timeColumn,
    columns: structure.columns,
    ...rows,
  };
}

export async function runPolicyNow(key: string): Promise<number> {
  ensurePolicy(key);
  return runPolicy(key);
}
