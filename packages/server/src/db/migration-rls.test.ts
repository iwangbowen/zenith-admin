import { describe, expect, it } from 'vitest';
import { inspectMigrationRls, postprocessGeneratedMigration } from './migration-rls';

const TENANT_TABLE_SQL = `
CREATE TABLE "widgets" (
  "id" integer PRIMARY KEY,
  "tenant_id" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "widgets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "widgets" AS PERMISSIVE FOR ALL TO "zenith_app" USING (true) WITH CHECK (true);--> statement-breakpoint
`;

describe('RLS 迁移生成补齐', () => {
  it('为本次生成的租户表自动补 FORCE RLS，并保持幂等', () => {
    const first = postprocessGeneratedMigration(TENANT_TABLE_SQL);
    expect(first.appendedTables).toEqual(['widgets']);
    expect(first.sql).toContain('ALTER TABLE "public"."widgets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint');

    const second = postprocessGeneratedMigration(first.sql);
    expect(second.appendedTables).toEqual([]);
    expect(second.sql).toBe(first.sql);
  });

  it('继承租户表要求同时生成 tenant_isolation_read 策略', () => {
    expect(() => postprocessGeneratedMigration(TENANT_TABLE_SQL, { inheritedTables: new Set(['widgets']) })).toThrow(
      /tenant_isolation_read/,
    );

    const inheritedSql = `${TENANT_TABLE_SQL}CREATE POLICY "tenant_isolation_read" ON "widgets" FOR SELECT TO "zenith_app" USING (true);--> statement-breakpoint\n`;
    const result = postprocessGeneratedMigration(inheritedSql, { inheritedTables: new Set(['widgets']) });
    expect(result.appendedTables).toEqual(['widgets']);
  });

  it('缺少 tenant_isolation 策略时拒绝生成', () => {
    const missingPolicy = 'ALTER TABLE "widgets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint\n';
    expect(() => postprocessGeneratedMigration(missingPolicy)).toThrow(/tenant_isolation/);
  });

  it('平台全局表不产生 FORCE 语句', () => {
    const platformSql = `
CREATE TABLE "platform_configs" (
  "id" integer PRIMARY KEY
);
--> statement-breakpoint
`;
    const result = postprocessGeneratedMigration(platformSql);
    expect(result.appendedTables).toEqual([]);
    expect(result.sql).toBe(platformSql);
  });
});

describe('整条迁移链 RLS 状态检查', () => {
  it('合并基线迁移与增量迁移中的 ENABLE / FORCE / 策略状态', () => {
    const baseline = `
ALTER TABLE "widgets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "widgets" USING (true);--> statement-breakpoint
ALTER TABLE "widgets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
`;
    const incremental = `
CREATE TABLE "gadgets" ("id" integer, "tenant_id" integer);
--> statement-breakpoint
ALTER TABLE "gadgets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "gadgets" USING (true);--> statement-breakpoint
ALTER TABLE "public"."gadgets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
`;
    const state = inspectMigrationRls([baseline, incremental]);
    expect(state.tables.get('widgets')).toMatchObject({ rlsEnabled: true, rlsForced: true });
    expect(state.tables.get('widgets')?.policies).toEqual(new Set(['tenant_isolation']));
    expect(state.tables.get('gadgets')).toMatchObject({ rlsEnabled: true, rlsForced: true });
    expect(state.tables.get('gadgets')?.policies).toEqual(new Set(['tenant_isolation']));
  });

  it('处理策略删除、表删除与重命名，并提取租户触发器', () => {
    const sql = `
ALTER TABLE "old_widgets" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "old_widgets" USING (true);
CREATE POLICY "tenant_isolation_read" ON "old_widgets" FOR SELECT USING (true);
DROP POLICY "tenant_isolation_read" ON "old_widgets";
ALTER TABLE "old_widgets" RENAME TO "widgets";
CREATE TRIGGER tenant_consistency BEFORE INSERT OR UPDATE ON "public"."widgets" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_child_tenant('parents', 'id', 'parent_id', 'int');
CREATE TRIGGER tenant_reference_consistency BEFORE INSERT OR UPDATE OF tenant_id, parent_id ON "public"."widgets" FOR EACH ROW EXECUTE FUNCTION app_security.enforce_tenant_references('parents', 'id', 'parent_id', 'exact', 'int');
CREATE TABLE "gone" ("id" integer);
DROP TABLE "gone";
`;
    const state = inspectMigrationRls([sql]);
    expect(state.tables.has('old_widgets')).toBe(false);
    expect(state.tables.get('widgets')?.policies).toEqual(new Set(['tenant_isolation']));
    expect(state.tables.has('gone')).toBe(false);
    expect(state.tenantConsistencyTriggers).toEqual(new Set(['widgets']));
    expect(state.tenantReferenceTriggers).toEqual(new Set(['widgets']));
  });
});
