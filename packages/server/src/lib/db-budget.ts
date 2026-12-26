/**
 * PostgreSQL 连接预算：把单个进程可能建立的全部连接池汇总成一个可核对的数字，
 * 启动时与 PG_MAX_CONNECTIONS 对照（单进程口径；多副本部署需再乘副本数）。
 *
 * 计入范围：业务池（postgres-js）、pg-boss 池（api 只发 2 / worker 显式上限）、
 * Mastra 存储+向量+observability 配额、LISTEN/NOTIFY 独立连接（缓存失效 1 + pg-boss listener 1 = 2）。
 * Mastra 池只在首次 AI/Studio 请求时懒创建，预算按全量计入，避免上线后才发现超限。
 */
import { config } from '../config';

export interface DbConnectionBudgetInput {
  business: number;
  pgboss: number;
  mastraStorage: number;
  mastraVector: number;
  mastraObservability: number;
  listen: number;
}

export interface DbConnectionBudget extends DbConnectionBudgetInput {
  total: number;
  pgMaxConnections: number;
  /** total / pgMaxConnections */
  ratio: number;
  level: 'ok' | 'warn' | 'error';
}

export function computeDbConnectionBudget(
  input: DbConnectionBudgetInput,
  pgMaxConnections: number,
): DbConnectionBudget {
  const total =
    input.business + input.pgboss + input.mastraStorage + input.mastraVector + input.mastraObservability + input.listen;
  const ratio = pgMaxConnections > 0 ? total / pgMaxConnections : 0;
  return {
    ...input,
    total,
    pgMaxConnections,
    ratio,
    level: ratio > 1 ? 'error' : ratio > 0.8 ? 'warn' : 'ok',
  };
}

/** 按当前进程角色汇总连接预算（all 角色取 worker 的 pg-boss 上限） */
export function currentProcessDbBudget(): DbConnectionBudget {
  const { roles, database } = config;
  return computeDbConnectionBudget(
    {
      business: database.maxConnections,
      pgboss: roles.worker ? database.pgbossWorkerMaxConnections : roles.api ? 2 : 0,
      mastraStorage: database.mastraStorageMaxConnections,
      mastraVector: database.mastraVectorMaxConnections,
      mastraObservability: database.mastraObservabilityMaxConnections,
      listen: 2,
    },
    database.pgMaxConnections,
  );
}

/**
 * 启动期预算校验：超过 PG_MAX_CONNECTIONS 在非开发环境拒绝启动，开发环境只告警。
 * 返回预算明细供调用方打日志；阈值（80% 预警 / 100% 拒绝）与部署文档保持一致。
 * 通过注入 logger 输出（与 assertRuntimeSecrets / assertRuntimeRoles 同约定），避免 console 绕过结构化日志。
 */
export function assertDbConnectionBudget(log: { warn(msg: string): void }): DbConnectionBudget {
  const budget = currentProcessDbBudget();
  const detail = `business=${budget.business} pgboss=${budget.pgboss} mastra=${budget.mastraStorage}+${budget.mastraVector}+${budget.mastraObservability} listen=${budget.listen} total=${budget.total} pgMax=${budget.pgMaxConnections} (${(budget.ratio * 100).toFixed(0)}%)`;
  if (budget.level === 'error') {
    if (!config.isDevelopment) {
      throw new Error(
        `[db-budget] 单进程连接预算超过 PG_MAX_CONNECTIONS，拒绝启动：${detail}。请调小连接池上限、检查 PG_MAX_CONNECTIONS 声明值或降低副本数`,
      );
    }
    log.warn(`[db-budget] 单进程连接预算超过 PG_MAX_CONNECTIONS（开发环境仅告警）：${detail}`);
  } else if (budget.level === 'warn') {
    log.warn(`[db-budget] 单进程连接预算已超过 PG_MAX_CONNECTIONS 的 80%，多副本部署可能超限：${detail}`);
  }
  return budget;
}
