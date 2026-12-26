import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from './pg-core';
import { timestamptz, timestampColumns } from './common';
import { tenantIdColumn } from './core';

const bytea = customType<{ data: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

export const commandScopeModeEnum = pgEnum('command_scope_mode', ['tenant', 'platform', 'tenantless', 'system']);
export const commandExecutionModeEnum = pgEnum('command_execution_mode', ['sync', 'durable']);
export const commandStatusEnum = pgEnum('command_status', ['pending', 'succeeded', 'failed']);
export const commandEffectStatusEnum = pgEnum('command_effect_status', ['pending', 'leased', 'succeeded', 'dead']);

/**
 * 统一写命令账本（热表，只保留命令级状态）。
 * 结果载荷拆分到 `command_results`，外部副作用在 `command_effects`；
 * 调度与租约只属于 `command_effects`，不再在命令行上维护无效的尝试 / 租约字段。
 */
export const commands = pgTable(
  'commands',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: tenantIdColumn(),
    scopeMode: commandScopeModeEnum().notNull(),
    scopeKey: varchar({ length: 200 }).notNull(),
    operationKey: varchar({ length: 220 }).notNull(),
    commandType: varchar({ length: 160 }).notNull(),
    idempotencyKeyHash: varchar({ length: 64 }),
    requestHash: varchar({ length: 64 }).notNull(),
    requestHashVersion: integer().notNull().default(1),
    executionMode: commandExecutionModeEnum().notNull(),
    status: commandStatusEnum().notNull().default('pending'),
    resultStatus: integer(),
    resultMessage: varchar({ length: 256 }),
    resourceRef: jsonb().$type<{ type: string; id: string | number } | null>(),
    lastError: text(),
    correlationId: varchar({ length: 64 }),
    expiresAt: timestamptz(),
    completedAt: timestamptz(),
    ...timestampColumns(),
  },
  (t) => [
    uniqueIndex('commands_idempotency_uq')
      .on(t.scopeKey, t.commandType, t.idempotencyKeyHash)
      .where(sql`${t.idempotencyKeyHash} is not null`),
    index('commands_expires_idx')
      .on(t.expiresAt, t.id)
      .where(sql`${t.status} in ('succeeded', 'failed')`),
    index('commands_scope_created_idx').on(t.scopeKey, t.createdAt),
    index('commands_tenant_id_idx').on(t.tenantId),
    check(
      'commands_idempotency_key_hash_length',
      sql`${t.idempotencyKeyHash} is null or length(${t.idempotencyKeyHash}) = 64`,
    ),
    check('commands_request_hash_length', sql`length(${t.requestHash}) = 64`),
    check(
      'commands_scope_mode_tenant_check',
      sql`(${t.scopeMode} = 'tenant' and ${t.tenantId} is not null) or (${t.scopeMode} <> 'tenant' and ${t.tenantId} is null)`,
    ),
  ],
);

export type CommandRow = typeof commands.$inferSelect;
export type NewCommand = typeof commands.$inferInsert;

/** 命令结果加密快照，与 commands 1:1；只存结果，不保留输入快照。 */
export const commandResults = pgTable(
  'command_results',
  {
    commandId: uuid()
      .primaryKey()
      .references(() => commands.id, { onDelete: 'cascade' }),
    tenantId: tenantIdColumn(),
    resultEncrypted: bytea(),
    resultBytes: integer().notNull().default(0),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('command_results_tenant_id_idx').on(t.tenantId),
    check('command_results_result_bytes_check', sql`${t.resultBytes} between 0 and 131072`),
  ],
);

export type CommandResultRow = typeof commandResults.$inferSelect;

/** 命令事务性 Outbox：外部副作用只能先写这里，提交后由 Worker 执行。 */
export const commandEffects = pgTable(
  'command_effects',
  {
    id: uuid().primaryKey().defaultRandom(),
    commandId: uuid()
      .notNull()
      .references(() => commands.id, { onDelete: 'cascade' }),
    tenantId: tenantIdColumn(),
    effectKey: varchar({ length: 128 }).notNull(),
    effectType: varchar({ length: 160 }).notNull(),
    payloadEncrypted: bytea(),
    retryPolicy: varchar({ length: 16 }).notNull().default('none'),
    status: commandEffectStatusEnum().notNull().default('pending'),
    attempts: integer().notNull().default(0),
    maxAttempts: integer().notNull().default(1),
    nextRunAt: timestamptz().defaultNow().notNull(),
    leaseOwner: varchar({ length: 128 }),
    leaseExpiresAt: timestamptz(),
    lastError: text(),
    completedAt: timestamptz(),
    traceParent: varchar({ length: 128 }),
    traceState: varchar({ length: 1024 }),
    ...timestampColumns(),
  },
  (t) => [
    unique('command_effects_command_key_uq').on(t.commandId, t.effectKey),
    index('command_effects_pending_idx')
      .on(t.nextRunAt, t.id)
      .where(sql`${t.status} = 'pending'`),
    index('command_effects_leased_idx')
      .on(t.leaseExpiresAt)
      .where(sql`${t.status} = 'leased'`),
    index('command_effects_command_idx').on(t.commandId),
    index('command_effects_tenant_id_idx').on(t.tenantId),
    check('command_effects_attempts_check', sql`${t.attempts} >= 0 and ${t.maxAttempts} >= 1`),
    check('command_effects_retry_policy_check', sql`${t.retryPolicy} in ('none', 'idempotent')`),
    check('command_effects_retry_policy_attempts_check', sql`${t.retryPolicy} = 'idempotent' or ${t.maxAttempts} = 1`),
  ],
);

export type CommandEffectRow = typeof commandEffects.$inferSelect;
export type NewCommandEffect = typeof commandEffects.$inferInsert;
