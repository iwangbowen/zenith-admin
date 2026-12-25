import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgEnum, pgTable, text, unique, uniqueIndex, uuid, varchar } from './pg-core';
import { timestamptz, timestampColumns } from './common';
import { tenantIdColumn } from './core';

export const commandExecutionModeEnum = pgEnum('command_execution_mode', ['sync', 'durable']);
export const commandStatusEnum = pgEnum('command_status', ['pending', 'running', 'succeeded', 'failed', 'cancelled']);
export const commandEffectStatusEnum = pgEnum('command_effect_status', [
  'pending',
  'leased',
  'succeeded',
  'failed',
  'dead',
]);

/**
 * 统一写命令账本（热表，保持窄表）。
 * 结果 / 输入载荷拆分到 `command_payloads`，外部副作用在 `command_effects`。
 */
export const commands = pgTable(
  'commands',
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: tenantIdColumn(),
    scopeKey: varchar({ length: 200 }).notNull(),
    commandType: varchar({ length: 160 }).notNull(),
    idempotencyKeyHash: varchar({ length: 64 }),
    requestHash: varchar({ length: 64 }).notNull(),
    requestHashVersion: integer().notNull().default(1),
    executionMode: commandExecutionModeEnum().notNull(),
    status: commandStatusEnum().notNull().default('pending'),
    attempts: integer().notNull().default(0),
    maxAttempts: integer().notNull().default(1),
    leaseOwner: varchar({ length: 128 }),
    leaseExpiresAt: timestamptz(),
    nextRunAt: timestamptz(),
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
    index('commands_active_idx')
      .on(t.status, t.nextRunAt, t.leaseExpiresAt)
      .where(sql`${t.status} in ('pending', 'running')`),
    index('commands_expires_idx')
      .on(t.expiresAt)
      .where(sql`${t.expiresAt} is not null`),
    index('commands_scope_created_idx').on(t.scopeKey, t.createdAt),
    index('commands_tenant_id_idx').on(t.tenantId),
    check(
      'commands_idempotency_key_hash_length',
      sql`${t.idempotencyKeyHash} is null or length(${t.idempotencyKeyHash}) = 64`,
    ),
    check('commands_request_hash_length', sql`length(${t.requestHash}) = 64`),
    check('commands_attempts_check', sql`${t.attempts} >= 0 and ${t.maxAttempts} >= 1`),
  ],
);

export type CommandRow = typeof commands.$inferSelect;
export type NewCommand = typeof commands.$inferInsert;

/** 命令输入 / 结果的加密载荷，与 commands 1:1，避免大字段污染热表。 */
export const commandPayloads = pgTable(
  'command_payloads',
  {
    commandId: uuid()
      .primaryKey()
      .references(() => commands.id, { onDelete: 'cascade' }),
    tenantId: tenantIdColumn(),
    inputEncrypted: text(),
    inputBytes: integer().notNull().default(0),
    resultEncrypted: text(),
    resultBytes: integer().notNull().default(0),
    errorEncrypted: text(),
    createdAt: timestamptz().defaultNow().notNull(),
  },
  (t) => [
    index('command_payloads_tenant_id_idx').on(t.tenantId),
    check('command_payloads_input_bytes_check', sql`${t.inputBytes} between 0 and 131072`),
    check('command_payloads_result_bytes_check', sql`${t.resultBytes} between 0 and 131072`),
  ],
);

export type CommandPayloadRow = typeof commandPayloads.$inferSelect;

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
    payloadEncrypted: text(),
    status: commandEffectStatusEnum().notNull().default('pending'),
    attempts: integer().notNull().default(0),
    maxAttempts: integer().notNull().default(5),
    nextRunAt: timestamptz().defaultNow(),
    leaseOwner: varchar({ length: 128 }),
    leaseExpiresAt: timestamptz(),
    lastError: text(),
    completedAt: timestamptz(),
    ...timestampColumns(),
  },
  (t) => [
    unique('command_effects_command_key_uq').on(t.commandId, t.effectKey),
    index('command_effects_active_idx')
      .on(t.status, t.nextRunAt, t.leaseExpiresAt)
      .where(sql`${t.status} in ('pending', 'leased')`),
    index('command_effects_command_idx').on(t.commandId),
    index('command_effects_tenant_id_idx').on(t.tenantId),
    check('command_effects_attempts_check', sql`${t.attempts} >= 0 and ${t.maxAttempts} >= 1`),
  ],
);

export type CommandEffectRow = typeof commandEffects.$inferSelect;
export type NewCommandEffect = typeof commandEffects.$inferInsert;
