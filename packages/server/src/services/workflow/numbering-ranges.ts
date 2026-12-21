import { db } from '../../db';
import { incrementNumberingCounter, type NumberingCounterKey } from '../platform/numbering-runtime';

const blockSize = 64n;
const cacheLimit = 4096;
const blocks = new Map<string, { next: bigint; high: bigint }>();
const refills = new Map<string, Promise<void>>();

/** Reserve only outside an instance transaction. Abandoned numbers are never returned. */
export async function takeWorkflowSequence(key: NumberingCounterKey): Promise<bigint> {
  const cacheKey = JSON.stringify([key.ruleId, key.scopeKey, key.periodKey]);
  for (;;) {
    const block = blocks.get(cacheKey);
    if (block) {
      const value = block.next;
      block.next += key.step;
      blocks.delete(cacheKey);
      if (block.next <= block.high) blocks.set(cacheKey, block);
      return value;
    }
    let refill = refills.get(cacheKey);
    if (!refill) {
      refill = incrementNumberingCounter(db, key, blockSize).then((high) => {
        if (blocks.size >= cacheLimit) blocks.delete(blocks.keys().next().value!);
        blocks.set(cacheKey, { next: high - (blockSize - 1n) * key.step, high });
      }).finally(() => refills.delete(cacheKey));
      refills.set(cacheKey, refill);
    }
    await refill;
  }
}
