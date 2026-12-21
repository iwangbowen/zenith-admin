import { AsyncLocalStorage } from 'node:async_hooks';

const consumerContext = new AsyncLocalStorage<string>();
const batchReads = new AsyncLocalStorage<Map<string, Promise<unknown>>>();
export function runInEventConsumer<T>(key: string, operation: () => Promise<T>): Promise<T> {
  return consumerContext.run(key, operation);
}
export function assertOutsideEventConsumer(): void {
  const key = consumerContext.getStore();
  if (key) throw new Error(`External HTTP is forbidden inside event consumer transaction: ${key}`);
}

/** Independent deliveries in a single transaction read one current configuration per key. */
export function runWithEventBatchReads<T>(operation: () => Promise<T>): Promise<T> {
  return batchReads.run(new Map(), operation);
}

export function readEventBatchConfiguration<T>(key: string, load: () => Promise<T>): Promise<T> {
  const reads = batchReads.getStore();
  if (!reads) return load();
  const cached = reads.get(key);
  if (cached) return cached as Promise<T>;
  const value = load();
  reads.set(key, value);
  return value;
}
