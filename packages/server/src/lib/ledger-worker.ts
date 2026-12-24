import { withSystemDbScope } from '../db/scope';

/** Scheduler-owned execution pool for a durable database ledger. Notifications are hints;
 * polling and completion refill always consult the ledger, including old IDs and future jobs. */
export interface LedgerWorkerRegistration<T> {
  concurrency: number;
  pollingIntervalMs?: number;
  nextDueDelayMs?: () => Promise<number | null>;
  claim: (available: number) => Promise<T[]>;
  execute: (item: T) => Promise<unknown>;
  afterDrain?: () => Promise<void>;
  onError: (error: unknown) => void;
}

export function createLedgerWorker<T>(registration: LedgerWorkerRegistration<T>) {
  const concurrency = Math.max(1, Math.floor(registration.concurrency));
  const inFlight = new Set<Promise<unknown>>();
  let stopped = true;
  let pumping: Promise<void> | null = null;
  let notified = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timerDeadline = Infinity;

  const armPoll = (nextDue?: number | null) => {
    if (stopped) return;
    const interval = registration.pollingIntervalMs ?? 2000;
    // Another worker can lock a due row between the claim and the peek.
    const delay = nextDue == null ? interval : Math.min(interval, Math.max(25, nextDue));
    const deadline = Date.now() + delay;
    if (timer && timerDeadline <= deadline) return;
    if (timer) clearTimeout(timer);
    timerDeadline = deadline;
    timer = setTimeout(() => {
      timer = null;
      timerDeadline = Infinity;
      wake();
    }, delay);
    timer.unref?.();
  };
  const pump = async () => {
    try {
      do {
        notified = false;
        while (!stopped && inFlight.size < concurrency) {
          const items = await withSystemDbScope('ledger-worker:claim', () =>
            registration.claim(concurrency - inFlight.size),
          );
          if (!items.length) {
            if (registration.nextDueDelayMs)
              armPoll(await withSystemDbScope('ledger-worker:next-due', () => registration.nextDueDelayMs!()));
            break;
          }
          // Claim only free slots: leases must never sit in an in-memory waiting queue.
          for (const item of items) {
            const execution = Promise.resolve()
              .then(() => withSystemDbScope('ledger-worker:execute', () => registration.execute(item)))
              .catch(registration.onError)
              .finally(() => {
                inFlight.delete(execution);
                wake();
              });
            inFlight.add(execution);
          }
        }
      } while (notified && !stopped && inFlight.size < concurrency);
    } catch (error) {
      registration.onError(error);
    } finally {
      pumping = null;
      armPoll();
    }
  };
  function wake() {
    if (stopped) return;
    notified = true;
    if (!pumping) pumping = Promise.resolve().then(pump);
    armPoll();
  }
  return {
    start() {
      stopped = false;
      wake();
    },
    wake,
    get active() {
      return inFlight.size;
    },
    get concurrency() {
      return concurrency;
    },
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      timerDeadline = Infinity;
      timer = null;
      await pumping;
      await Promise.allSettled([...inFlight]);
      if (registration.afterDrain)
        await withSystemDbScope('ledger-worker:after-drain', () => registration.afterDrain!());
    },
  };
}
