import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import logger from '../lib/logger';
import { createPgClient } from './client';

interface RoleSpec {
  readonly name: string;
  readonly password: string | null;
  readonly attributes: string;
}

const quoteLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`;

export function bootstrapRoleSpecs(): RoleSpec[] {
  return [
    {
      name: 'zenith_owner',
      password: process.env.ZENITH_OWNER_PASSWORD ?? 'zenith_owner',
      attributes: 'LOGIN SUPERUSER',
    },
    {
      name: 'zenith_app',
      password: process.env.ZENITH_APP_PASSWORD ?? 'zenith_app',
      attributes: 'LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION INHERIT',
    },
    {
      name: 'zenith_admin',
      password: process.env.ZENITH_ADMIN_PASSWORD ?? 'zenith_admin',
      attributes: 'LOGIN SUPERUSER',
    },
    {
      name: 'zenith_readonly',
      password: null,
      attributes: 'NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
    },
  ];
}

/** 使用超级用户/管理员连接创建或更新运行时角色（幂等）。 */
export async function bootstrapDatabaseRoles(bootstrapUrl: string): Promise<void> {
  const sql = createPgClient(bootstrapUrl, { max: 1, onnotice: () => undefined });
  try {
    for (const role of bootstrapRoleSpecs()) {
      const [existing] = await sql`select 1 from pg_roles where rolname = ${role.name}`;
      if (!existing) await sql.unsafe(`CREATE ROLE "${role.name}" ${role.attributes}`);
      if (role.password !== null) {
        await sql.unsafe(`ALTER ROLE "${role.name}" ${role.attributes} PASSWORD ${quoteLiteral(role.password)}`);
      } else {
        await sql.unsafe(`ALTER ROLE "${role.name}" ${role.attributes}`);
      }
      logger.info(`[bootstrap-roles] ${role.name} 已就绪`);
    }
  } finally {
    await sql.end({ timeout: 5 }).catch(() => undefined);
  }
}

const isCliEntry = () => {
  const entry = process.argv[1];
  if (!entry) return false;
  const here = path.resolve(fileURLToPath(import.meta.url));
  const resolved = path.resolve(entry);
  return here === resolved || here.replace(/\.ts$/, '') === resolved.replace(/\.ts$/, '');
};

if (isCliEntry()) {
  const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.env');
  if (!process.env.DATABASE_BOOTSTRAP_URL && existsSync(envFile)) process.loadEnvFile(envFile);
  const bootstrapUrl =
    process.env.DATABASE_BOOTSTRAP_URL ?? process.env.DATABASE_MIGRATION_URL ?? process.env.DATABASE_URL;
  if (!bootstrapUrl) {
    logger.error('[bootstrap-roles] 缺少 DATABASE_BOOTSTRAP_URL（超级用户/管理员连接串）');
    process.exitCode = 1;
  } else {
    bootstrapDatabaseRoles(bootstrapUrl).catch((err) => {
      logger.error('[bootstrap-roles] 创建/更新角色失败:', err);
      process.exitCode = 1;
    });
  }
}
