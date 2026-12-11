/**
 * 注册表摘要（② Phase 1B-2）：封印后由进程入口计算并写入节点心跳，
 * 供破坏性对账围栏（pg-boss-scheduler/reconcile-gate.ts）识别混版本/异注册表副本，
 * 也供健康端点之外的排障（节点表直接可见哪台副本注册表不同）。
 *
 * 摘要输入：应用版本 + 声明模块结果（名称/critical/是否成功）+ 已注册任务类型。
 * 任一输入不同则摘要不同——滚动发布期间的新旧副本天然不同摘要，对账被围栏挡住。
 */
import { createHash } from 'node:crypto';
import type { BackgroundModuleHealth } from './health-probe-state';

let current: { hash: string; modules: string[] } | null = null;

export function computeRegistryDigest(input: {
  version: string;
  modules: Pick<BackgroundModuleHealth, 'name' | 'critical' | 'ok'>[];
  taskTypes: string[];
}): string {
  const payload = JSON.stringify({
    version: input.version,
    modules: input.modules.map((m) => [m.name, m.critical ? 1 : 0, m.ok ? 1 : 0]).sort(),
    taskTypes: [...input.taskTypes].sort(),
  });
  return createHash('sha256').update(payload).digest('hex');
}

export function setRegistryDigest(hash: string, modules: string[]): void {
  current = { hash, modules: [...modules] };
}

/** 封印前（声明进行中）为 null：心跳写入 null，对账围栏对「未设置」不做 digest 比对（只看版本与 leader） */
export function getRegistryDigest(): { hash: string | null; modules: string[] | null } {
  // 返回副本：modules 与 setRegistryDigest 入参对称，调用方改数组不会污染进程内状态
  return { hash: current?.hash ?? null, modules: current ? [...current.modules] : null };
}
