import { AsyncLocalStorage } from 'node:async_hooks';
import { sql } from 'drizzle-orm';
import type { TransactionSql } from 'postgres';
import type { DbTransaction } from './types';

const driverScope = new AsyncLocalStorage<TransactionSql>();
const drivers = new WeakMap<object, TransactionSql>();

export function runWithTransactionDriver(client: object, run: () => unknown): unknown {
  return driverScope.run(client as TransactionSql, run);
}

export function bindTransactionDriver(tx: object): void {
  const driver = driverScope.getStore();
  if (driver) drivers.set(tx, driver);
}

type BindValue = string | number | boolean | Date | null;

/** Fixed, parameterized writes and locks. Parameters can never become SQL text. */
export function transactionStatement<Key extends string>(parts: TemplateStringsArray, ...keys: Key[]) {
  const text = parts.reduce((query, part, index) => `${query}$${index}${part}`);
  return async (tx: DbTransaction, values: Record<Key, BindValue>): Promise<void> => {
    const params = keys.map((key) => values[key]);
    const driver = drivers.get(tx);
    if (driver) await driver.unsafe(text, params, { prepare: true });
    else await tx.execute(sql(parts, ...params));
  };
}
