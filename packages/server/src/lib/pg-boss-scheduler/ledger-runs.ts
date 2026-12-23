type Timing = { startedAt: Date; endedAt: Date; durationMs: number };
type Summary = Timing & { batches: number };

/** Coalesce durable-ledger scheduler telemetry. The ledger itself keeps each execution attempt. */
export function createLedgerRunReporter(
  saveSuccess: (summary: Summary) => Promise<unknown>,
  saveFailure: (timing: Timing, error: unknown) => Promise<unknown>,
  onError: (error: unknown) => void,
) {
  let summary: Summary | undefined;
  let write: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function schedule() {
    timer ??= setTimeout(() => {
      void flush();
    }, 2000).unref();
  }

  async function flush() {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (write) return write;
    if (!summary) return;
    const current = summary;
    summary = undefined;
    write = Promise.resolve()
      .then(() => saveSuccess(current))
      .then(() => undefined, onError)
      .finally(() => {
        write = undefined;
        if (summary) schedule();
      });
    return write;
  }

  return {
    async execute(run: () => Promise<unknown>) {
      const startedAt = new Date();
      try {
        await run();
      } catch (error) {
        const endedAt = new Date();
        if (write) await write;
        await flush();
        await saveFailure({ startedAt, endedAt, durationMs: endedAt.getTime() - startedAt.getTime() }, error);
        throw error;
      }
      const endedAt = new Date();
      summary = {
        startedAt: !summary || startedAt > summary.startedAt ? startedAt : summary.startedAt,
        endedAt,
        durationMs: Math.max(summary?.durationMs ?? 0, endedAt.getTime() - startedAt.getTime()),
        batches: (summary?.batches ?? 0) + 1,
      };
      if (!write) schedule();
    },
    async stop() {
      do {
        await flush();
      } while (summary);
    },
  };
}
