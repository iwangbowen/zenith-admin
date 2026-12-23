/**
 * 破坏性对账围栏（② Phase 1B-2）：orphan 清理与队列对账删除的都是
 * 「本进程注册表未声明」的东西。滚动发布时新旧版本共存，每个副本都用自己的注册表对账，
 * 就会互相删除对方的任务/队列/schedule。故执行对账前必须同时满足：
 *   1. 无其他活跃执行副本版本与自身不同（混版本窗口跳过，等旧副本下线后由新副本对账）；
 *   2. 无其他活跃执行副本注册表摘要与自身不同（自身摘要未设置时此项不拦截，靠版本+leader 兜底）；
 *   3. 自己是最老活跃执行副本（leader 选举：startedAt 最早者胜出，平局按 nodeId）。
 * 任一不满足只告警跳过（不删除），下一轮启动/对账时条件满足再执行——宁可晚删，不可误删。
 *
 * 「执行副本」= worker 角色进程：api-only 进程同样上报心跳，但从不执行对账，
 * 不参与版本/摘要比较与 leader 选举（否则拆分部署中先启动的 api 会永久占住 leader）。
 */
import { and, asc, eq, gte } from 'drizzle-orm';
import { CRON_HEALTH_RULES } from '@zenith/shared/platform';
import { config } from '../../config';
import { db } from '../../db';
import { systemSchedulerNodes } from '../../db/schema';
import logger from '../logger';
import { getRegistryDigest } from '../registry-digest';
import { schedulerNodeId } from './state';

export async function shouldRunSchedulerReconcile(reason: string): Promise<boolean> {
  const staleBefore = new Date(Date.now() - CRON_HEALTH_RULES.schedulerHeartbeatStaleMs);
  const rows = await db
    .select({
      nodeId: systemSchedulerNodes.nodeId,
      roles: systemSchedulerNodes.roles,
      version: systemSchedulerNodes.version,
      registryHash: systemSchedulerNodes.registryHash,
      startedAt: systemSchedulerNodes.startedAt,
    })
    .from(systemSchedulerNodes)
    .where(and(eq(systemSchedulerNodes.active, true), gte(systemSchedulerNodes.lastHeartbeatAt, staleBefore)))
    .orderBy(asc(systemSchedulerNodes.startedAt), asc(systemSchedulerNodes.nodeId));

  // api-only 进程也写心跳但从不执行对账：只让 worker 角色参与比较与 leader 选举
  const executors = rows.filter((r) => r.roles.includes('worker'));
  const others = executors.filter((r) => r.nodeId !== schedulerNodeId);
  if (others.length === 0) return true;

  const ownVersion = config.otel.serviceVersion;
  const mixedVersion = others.filter((r) => r.version && ownVersion && r.version !== ownVersion);
  if (mixedVersion.length > 0) {
    logger.warn(
      `[scheduler-reconcile] 跳过${reason}：检测到其他版本活跃副本（${mixedVersion.map((r) => `${r.nodeId}@${r.version}`).join(', ')}），滚动发布窗口内不对账`,
      { reason },
    );
    return false;
  }

  const ownHash = getRegistryDigest().hash;
  if (ownHash) {
    const mixedDigest = others.filter((r) => r.registryHash && r.registryHash !== ownHash);
    if (mixedDigest.length > 0) {
      logger.warn(
        `[scheduler-reconcile] 跳过${reason}：其他副本注册表摘要与自身不同（${mixedDigest.map((r) => r.nodeId).join(', ')}），不对账`,
        { reason },
      );
      return false;
    }
  }

  // leader = startedAt 最早的活跃执行副本（executors 已按 startedAt, nodeId 排序）；
  // 自身心跳行可能尚未落库，此时不选自己
  const leader = executors[0];
  if (leader && leader.nodeId !== schedulerNodeId) {
    logger.info(
      `[scheduler-reconcile] 跳过${reason}：本节点非最老活跃节点（leader=${leader.nodeId}），由 leader 对账`,
      { reason },
    );
    return false;
  }
  return true;
}
