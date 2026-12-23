/**
 * 领域事件记录端口（② Phase 4 首个接缝）：lib 层禁止直接 import services，
 * 任务中心等基础设施模块改经本端口记录领域事件；具体实现由 bootstrap 在启动早期注册
 * （services/platform/relations/events.service 的 recordDomainEvent 即适配器）。
 * 输入类型与实现保持结构一致，端口本身不依赖任何 service。
 */
import type { DomainEventPayload, DomainEventType } from '@zenith/shared/platform';
import type { EntityRef } from '@zenith/shared/core';
import type { DbTransaction } from '../../db/types';
import type { AuditSubjectRef } from '../audit-subject';

export interface RecordDomainEventInput<K extends DomainEventType = DomainEventType> {
  readonly eventType: K;
  readonly payload: DomainEventPayload<K>;
  readonly subjects: readonly AuditSubjectRef[];
  readonly actor?: EntityRef;
  readonly source: EntityRef;
  readonly correlationId?: string | null;
  readonly parentRef?: string | null;
  readonly dedupeKey?: string | null;
  /** Exact business ownership, including explicit null for a platform object. */
  readonly tenantId: number | null;
}

export interface DomainEventRecorder {
  record<K extends DomainEventType>(tx: DbTransaction, input: RecordDomainEventInput<K>): Promise<number>;
  recordNewBatch?: (tx: DbTransaction, input: readonly RecordDomainEventInput[]) => Promise<void>;
}

export async function recordNewDomainEventsViaPort(
  tx: DbTransaction,
  input: readonly RecordDomainEventInput[],
): Promise<void> {
  if (!input.length) return;
  if (!recorder?.recordNewBatch) throw new Error('DomainEventRecorder batch port is not configured');
  await recorder.recordNewBatch(tx, input);
}

let recorder: DomainEventRecorder | null = null;

/** bootstrap 组合根注册（幂等：重复注册以最后一次为准，仅测试可能多次调用） */
export function registerDomainEventRecorder(next: DomainEventRecorder): void {
  recorder = next;
}

export async function recordDomainEventViaPort<K extends DomainEventType>(
  tx: DbTransaction,
  input: RecordDomainEventInput<K>,
): Promise<number> {
  if (!recorder) throw new Error('DomainEventRecorder 未注册：bootstrap 未完成端口接线');
  return recorder.record(tx, input);
}
