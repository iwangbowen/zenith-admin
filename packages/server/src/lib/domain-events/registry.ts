import type { DbTransaction } from '../../db/types';
import type { ConsumerDeliveryRow, OutboxEventRow } from '../../db/schema/event-outbox';

export interface ConsumerResult {
  outcome: 'completed' | 'handed_off' | 'skipped';
  reason?: string;
  refs?: Record<string, unknown>;
}
export type EventCandidate = Pick<OutboxEventRow, 'eventType' | 'domain' | 'payload'> &
  Partial<Pick<OutboxEventRow, 'scope'>>;
export type ClaimedFact = { event: OutboxEventRow; receipt: ConsumerDeliveryRow };
export interface EventConsumer {
  key: string;
  domain?: string;
  matches: (event: EventCandidate) => boolean;
  /** A no-op proved by the immutable event, independent of live subscriptions and permissions. */
  skipPublication?: (event: EventCandidate) => boolean;
  after?: readonly string[];
  lane?: 'business' | 'analytics';
  handle: (tx: DbTransaction, event: OutboxEventRow, delivery: ConsumerDeliveryRow) => Promise<ConsumerResult>;
  handleBatch?: (tx: DbTransaction, facts: readonly ClaimedFact[]) => Promise<readonly ConsumerResult[]>;
}

const consumers = new Map<string, EventConsumer>();
let byDomain = new Map<string, readonly EventConsumer[]>();
let anyDomain: readonly EventConsumer[] = [];
let sealed = false;
export function registerEventConsumer(consumer: EventConsumer): void {
  if (sealed) throw new Error(`Event consumer registry is already sealed: ${consumer.key}`);
  if (consumers.has(consumer.key)) throw new Error(`Duplicate event consumer: ${consumer.key}`);
  consumers.set(consumer.key, consumer);
}
/** Seal after bootstrap so every published fact sees the complete, immutable consumer catalog. */
export function sealEventConsumerRegistry(): void {
  if (consumers.size === 0) throw new Error('Cannot seal an empty event consumer registry');
  const visiting = new Set<string>();
  const visited = new Set<string>();
  function visit(key: string): void {
    if (visiting.has(key)) throw new Error(`Cyclic event consumer dependency: ${key}`);
    if (visited.has(key)) return;
    visiting.add(key);
    for (const dependency of getEventConsumer(key).after ?? []) visit(dependency);
    visiting.delete(key);
    visited.add(key);
  }
  for (const key of consumers.keys()) visit(key);
  const catalog = [...consumers.values()];
  anyDomain = catalog.filter((consumer) => consumer.domain === undefined);
  byDomain = new Map(
    [...new Set(catalog.flatMap((consumer) => (consumer.domain ? [consumer.domain] : [])))].map((domain) => [
      domain,
      catalog.filter((consumer) => consumer.domain === undefined || consumer.domain === domain),
    ]),
  );
  sealed = true;
}
export function assertEventConsumerRegistrySealed(): void {
  if (!sealed) throw new Error('Event consumer registry must be sealed before publication');
}
/** Test isolation only; production bootstrap seals once for the process lifetime. */
export function __resetEventConsumerRegistryForTest(): void {
  consumers.clear();
  byDomain.clear();
  anyDomain = [];
  sealed = false;
}
export function getEventConsumer(key: string): EventConsumer {
  const consumer = consumers.get(key);
  if (!consumer) throw new Error(`Event consumer is not registered: ${key}`);
  return consumer;
}
export function matchingEventConsumers(event: EventCandidate): EventConsumer[] {
  assertEventConsumerRegistrySealed();
  const matches = (byDomain.get(event.domain) ?? anyDomain).filter((consumer) => consumer.matches(event));
  if (matches.every((consumer) => !consumer.after?.length)) {
    return matches.filter((consumer) => !consumer.skipPublication?.(event));
  }
  const keys = new Set(matches.map((consumer) => consumer.key));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visit = (key: string) => {
    if (visiting.has(key)) throw new Error(`Cyclic event consumer dependency: ${key}`);
    if (visited.has(key)) return;
    visiting.add(key);
    for (const dependency of getEventConsumer(key).after ?? []) {
      if (!keys.has(dependency)) throw new Error(`Missing event consumer dependency: ${key} -> ${dependency}`);
      visit(dependency);
    }
    visiting.delete(key);
    visited.add(key);
  };
  for (const key of keys) visit(key);
  const required = new Set(matches.flatMap((consumer) => [...(consumer.after ?? [])]));
  return matches.filter((consumer) => required.has(consumer.key) || !consumer.skipPublication?.(event));
}

export class PermanentEventError extends Error {}
export class EventLeaseLostError extends Error {
  constructor() {
    super('Event consumer lease is no longer owned');
  }
}
