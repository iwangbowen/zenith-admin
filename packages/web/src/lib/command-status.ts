import { MEMBER_TOKEN_KEY, TOKEN_KEY, type AnyOperation } from '@zenith/shared/core';
import { isCommandAccepted, type CommandAccepted } from '@zenith/shared/platform';

export type CommandClientKey = 'admin' | 'member' | 'approval' | 'public';

export interface StoredCommandRecord {
  readonly commandId: string;
  readonly commandType: string;
  readonly operationKey: string;
  readonly clientKey: CommandClientKey;
  readonly accountKey: string;
  readonly createdAt: number;
}

export type CommandStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> &
  Partial<Pick<Storage, 'key' | 'length'>>;

/** 当前的 durable 命令恢复账本版本；旧 `zenith:command:*` 单命令键在首次访问时清理。 */
export const COMMAND_RECORDS_STORAGE_KEY = 'zenith:commands:v2';
const LEGACY_COMMAND_KEY_PREFIX = 'zenith:command:';
const MAX_STORED_COMMAND_RECORDS = 64;

interface StoredLedger {
  readonly version: 2;
  readonly records: Record<string, StoredCommandRecord>;
}

const listeners = new Set<() => void>();
let snapshotCache: readonly StoredCommandRecord[] | null = null;

function defaultStorage(): CommandStorage | null {
  try {
    return typeof globalThis.sessionStorage === 'undefined' ? null : globalThis.sessionStorage;
  } catch {
    return null;
  }
}

function defaultLocalStorage(): Pick<Storage, 'getItem'> | null {
  try {
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

/** 清掉 v1 单命令键（key 只按 commandType 存一条）及更早版本残留。 */
export function clearLegacyCommandStorage(storage?: CommandStorage): void {
  const store = storage ?? defaultStorage();
  if (!store || typeof store.length !== 'number' || typeof store.key !== 'function') return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key && (key.startsWith(LEGACY_COMMAND_KEY_PREFIX) || key === 'zenith:commands:v1')) keys.push(key);
    }
    for (const key of keys) store.removeItem(key);
  } catch {
    // sessionStorage 不可用时忽略迁移清理
  }
}

clearLegacyCommandStorage();

function isCommandClientKey(value: unknown): value is CommandClientKey {
  return value === 'admin' || value === 'member' || value === 'approval' || value === 'public';
}

function isRecord(value: unknown): value is StoredCommandRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.commandId === 'string' &&
    record.commandId.length > 0 &&
    typeof record.commandType === 'string' &&
    typeof record.operationKey === 'string' &&
    isCommandClientKey(record.clientKey) &&
    typeof record.accountKey === 'string' &&
    typeof record.createdAt === 'number' &&
    Number.isFinite(record.createdAt)
  );
}

function recordStorageKey(record: Pick<StoredCommandRecord, 'clientKey' | 'accountKey' | 'commandId'>): string {
  return `${record.clientKey}:${record.accountKey}:${record.commandId}`;
}

function readLedger(storage?: CommandStorage): Record<string, StoredCommandRecord> {
  const store = storage ?? defaultStorage();
  if (!store) return {};
  clearLegacyCommandStorage(store);
  try {
    const raw = store.getItem(COMMAND_RECORDS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Partial<StoredLedger>;
    if (!parsed || parsed.version !== 2 || !parsed.records || typeof parsed.records !== 'object') {
      store.removeItem(COMMAND_RECORDS_STORAGE_KEY);
      return {};
    }
    const records: Record<string, StoredCommandRecord> = {};
    for (const [key, value] of Object.entries(parsed.records)) {
      if (isRecord(value)) records[key] = value;
    }
    return records;
  } catch {
    try {
      store.removeItem(COMMAND_RECORDS_STORAGE_KEY);
    } catch {
      // ignore unavailable storage
    }
    return {};
  }
}

function writeLedger(records: Record<string, StoredCommandRecord>, storage?: CommandStorage): void {
  const store = storage ?? defaultStorage();
  if (!store) return;
  const entries = Object.entries(records)
    .sort((left, right) => right[1].createdAt - left[1].createdAt)
    .slice(0, MAX_STORED_COMMAND_RECORDS);
  try {
    if (entries.length === 0) {
      store.removeItem(COMMAND_RECORDS_STORAGE_KEY);
      return;
    }
    const ledger: StoredLedger = { version: 2, records: Object.fromEntries(entries) };
    store.setItem(COMMAND_RECORDS_STORAGE_KEY, JSON.stringify(ledger));
  } catch {
    // sessionStorage 满或被禁用时不影响提交主链路
  }
}

function emitChange(): void {
  snapshotCache = null;
  for (const listener of listeners) listener();
}

function sortedRecords(records: Record<string, StoredCommandRecord>): StoredCommandRecord[] {
  return Object.values(records).sort((left, right) => right.createdAt - left.createdAt);
}

export function subscribeCommandRecords(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getCommandRecordsSnapshot(): readonly StoredCommandRecord[] {
  snapshotCache ??= sortedRecords(readLedger());
  return snapshotCache;
}

export function listCommandRecords(storage?: CommandStorage): StoredCommandRecord[] {
  return sortedRecords(readLedger(storage));
}

export function rememberCommandRecord(record: StoredCommandRecord, storage?: CommandStorage): void {
  const records = readLedger(storage);
  records[recordStorageKey(record)] = record;
  writeLedger(records, storage);
  emitChange();
}

export function removeCommandRecord(commandId: string, storage?: CommandStorage): void {
  const records = readLedger(storage);
  let changed = false;
  for (const [key, record] of Object.entries(records)) {
    if (record.commandId !== commandId) continue;
    delete records[key];
    changed = true;
  }
  if (!changed) return;
  writeLedger(records, storage);
  emitChange();
}

export function resetCommandRecordsForTest(): void {
  try {
    defaultStorage()?.removeItem(COMMAND_RECORDS_STORAGE_KEY);
  } catch {
    // ignore
  }
  emitChange();
}

export function commandStorageKey(): string {
  return COMMAND_RECORDS_STORAGE_KEY;
}

/** 兼容旧调用：按 scope（通常是 commandType）记录一条命令；新代码使用 rememberCommandRecord。 */
export function rememberCommandId(scope: string, commandId: string, storage?: CommandStorage): void {
  rememberCommandRecord(
    {
      commandId,
      commandType: scope,
      operationKey: scope,
      clientKey: 'admin',
      accountKey: commandAccountKey('admin'),
      createdAt: Date.now(),
    },
    storage,
  );
}

export function recallCommandId(scope: string, storage?: CommandStorage): string | null {
  const records = listCommandRecords(storage);
  return records.find((record) => record.commandType === scope || record.operationKey === scope)?.commandId ?? null;
}

export function forgetCommandId(scope: string, storage?: CommandStorage): void {
  const records = readLedger(storage);
  let changed = false;
  for (const [key, record] of Object.entries(records)) {
    if (record.commandType !== scope && record.operationKey !== scope) continue;
    delete records[key];
    changed = true;
  }
  if (!changed) return;
  writeLedger(records, storage);
  emitChange();
}

export function commandScopeOf(op: AnyOperation): string | null {
  return op.command?.execution === 'durable' ? op.command.type : null;
}

export function commandOperationKeyOf(op: AnyOperation): string {
  return `${op.method.toUpperCase()} ${op.fullPath}`;
}

function tokenHash(token: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < token.length; index += 1) {
    hash ^= token.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function subjectFromToken(token: string | null | undefined): string | null {
  if (!token) return null;
  try {
    const segment = token.split('.')[1];
    if (segment) {
      const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(atob(normalized)) as Record<string, unknown>;
      for (const key of ['userId', 'memberId', 'sub', 'id', 'username']) {
        const value = payload[key];
        if (typeof value === 'string' && value) return value;
        if (typeof value === 'number' && Number.isFinite(value)) return String(value);
      }
    }
  } catch {
    // opaque token fallback
  }
  return `token-${tokenHash(token)}`;
}

/** 当前凭证所属账号；命令恢复记录按 客户端类型 + 账号 + commandId 隔离。 */
export function commandAccountKey(clientKey: CommandClientKey): string {
  if (clientKey === 'public') return 'public';
  const storage = defaultLocalStorage();
  if (!storage) return 'anonymous';
  try {
    const tokenKey = clientKey === 'member' ? MEMBER_TOKEN_KEY : TOKEN_KEY;
    const subject = subjectFromToken(storage.getItem(tokenKey));
    return subject ? `${clientKey}:${subject}` : `${clientKey}:anonymous`;
  } catch {
    return `${clientKey}:anonymous`;
  }
}

const COMMAND_TERMINAL_FAILURE = Symbol('commandTerminalFailure');

export function markCommandTerminalFailure<T extends object>(value: T): T {
  Object.defineProperty(value, COMMAND_TERMINAL_FAILURE, {
    value: true,
    enumerable: false,
    configurable: true,
  });
  return value;
}

export function isCommandTerminalFailure(value: unknown): boolean {
  return Boolean(
    value && typeof value === 'object' && (value as Record<PropertyKey, unknown>)[COMMAND_TERMINAL_FAILURE] === true,
  );
}

/** 判断一个 durable 命令响应是否为终态失败（区别于 504 等待超时与网络/503 瞬态错误）。 */
export function isDurableTerminalFailure(value: unknown): boolean {
  if (isCommandTerminalFailure(value)) return true;
  if (!value || typeof value !== 'object') return false;
  const code = (value as { code?: unknown }).code;
  if (typeof code !== 'number') return false;
  if (code === 0 || code === -1 || code === 408 || code === 425 || code === 429 || code === 503 || code === 504) {
    return false;
  }
  return code >= 400 && code < 600;
}

export function commandAcceptedOf(value: unknown): CommandAccepted | null {
  return isCommandAccepted(value) ? value : null;
}
