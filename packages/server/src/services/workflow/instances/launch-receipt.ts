import { createHash } from 'node:crypto';
import { stableStringify } from '@zenith/shared/core';
import { eq, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { DbExecutor, DbTransaction } from '../../../db/types';
import { workflowLaunchReceipts } from '../../../db/schema';

const fingerprint = (value: unknown) => createHash('sha256').update(stableStringify(value)).digest('hex');

export function workflowLaunchReceipt(key: string, userId: number, tenantId: number | null, request: object) {
  return { key: fingerprint([tenantId, userId, key]), requestHash: fingerprint(request) };
}

type LaunchReceipt = ReturnType<typeof workflowLaunchReceipt>;

export async function findWorkflowLaunch(
  executor: DbExecutor,
  receipt: LaunchReceipt | undefined,
): Promise<number | undefined> {
  if (!receipt) return undefined;
  const [row] = await executor
    .select()
    .from(workflowLaunchReceipts)
    .where(eq(workflowLaunchReceipts.key, receipt.key))
    .limit(1);
  if (!row) return undefined;
  if (row.requestHash !== receipt.requestHash) throw new HTTPException(409, { message: '同一幂等键不能提交不同内容' });
  if (row.instanceId == null) throw new HTTPException(410, { message: '该幂等键关联的流程实例已删除' });
  return row.instanceId;
}

export async function lockWorkflowLaunch(
  tx: DbTransaction,
  receipt: LaunchReceipt | undefined,
): Promise<number | undefined> {
  if (!receipt) return undefined;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'workflow-launch:' + receipt.key}, 0))`);
  return findWorkflowLaunch(tx, receipt);
}

export async function recordWorkflowLaunch(tx: DbTransaction, receipt: LaunchReceipt | undefined, instanceId: number) {
  if (receipt) await tx.insert(workflowLaunchReceipts).values({ ...receipt, instanceId });
}
