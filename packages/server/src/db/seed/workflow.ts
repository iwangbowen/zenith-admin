import {
  workflowCategories,
  workflowForms,
  workflowDataSources,
  workflowConnectors,
  workflowTemplates,
  ruleDecisionTables,
  ruleDecisionFlows,
  ruleLists,
  ruleListItems,
  ruleScorecards,
} from '../schema';
import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import {
  SEED_WORKFLOW_CATEGORIES,
  SEED_WORKFLOW_FORMS,
  SEED_WORKFLOW_DATA_SOURCES,
  SEED_WORKFLOW_CONNECTORS,
  SEED_WORKFLOW_TEMPLATES,
  SEED_DECISION_TABLES,
  SEED_DECISION_FLOWS,
  SEED_RULE_LISTS,
  SEED_RULE_LIST_ITEMS,
  SEED_RULE_SCORECARDS,
} from '@zenith/shared/seed';
import type { SeedContext } from './context';

export async function seedWorkflow(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ── 流程分类（数据来源：@zenith/shared SEED_WORKFLOW_CATEGORIES）──────────────
  // tenantId 留空（平台级），由超管可见；created_by/updated_by 由 db Proxy 注入。
  await db
    .insert(workflowCategories)
    .overridingSystemValue()
    .values(
      SEED_WORKFLOW_CATEGORIES.map(({ id, name, code, icon, color, sort, description }) => ({
        id,
        name,
        code,
        icon,
        color,
        sort,
        description,
        tenantId: null,
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('workflow_categories_id_seq', GREATEST((SELECT MAX(id) FROM workflow_categories), 1))`,
  );
  logger.info('  ✔ Workflow categories seeded (onConflictDoNothing)');

  // ── 流程表单库（数据来源：@zenith/shared SEED_WORKFLOW_FORMS）────────────────
  // tenantId 留空（平台级），由超管可见；created_by/updated_by 由 db Proxy 注入。
  await db
    .insert(workflowForms)
    .overridingSystemValue()
    .values(
      SEED_WORKFLOW_FORMS.map(({ id, name, code, description, categoryId, schema, status }) => ({
        id,
        name,
        code,
        description,
        categoryId,
        schema,
        status,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('workflow_forms_id_seq', GREATEST((SELECT MAX(id) FROM workflow_forms), 1))`);
  logger.info('  ✔ Workflow forms seeded (onConflictDoNothing)');

  // ── 流程远程数据源（数据来源：@zenith/shared SEED_WORKFLOW_DATA_SOURCES）──────
  await db
    .insert(workflowDataSources)
    .overridingSystemValue()
    .values(
      SEED_WORKFLOW_DATA_SOURCES.map(
        ({ id, name, method, url, itemsPath, valueField, labelField, keywordParam, status, remark }) => ({
          id,
          name,
          method,
          url,
          headersEncrypted: null,
          itemsPath: itemsPath ?? undefined,
          valueField,
          labelField,
          keywordParam: keywordParam ?? undefined,
          status,
          remark: remark ?? undefined,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('workflow_data_sources_id_seq', GREATEST((SELECT MAX(id) FROM workflow_data_sources), 1))`,
  );
  logger.info('  ✔ Workflow data sources seeded (onConflictDoNothing)');

  // ── 流程连接器（数据来源：@zenith/shared SEED_WORKFLOW_CONNECTORS）──────────────
  await db
    .insert(workflowConnectors)
    .overridingSystemValue()
    .values(
      SEED_WORKFLOW_CONNECTORS.map(
        ({
          id,
          name,
          code,
          description,
          type,
          config,
          timeoutMs,
          retryMax,
          circuitBreakerEnabled,
          failureThreshold,
          cooldownSec,
          rateLimitEnabled,
          rateLimitWindowSec,
          rateLimitMax,
          status,
        }) => ({
          id,
          name,
          code,
          description,
          type,
          config,
          credentialsEncrypted: null,
          timeoutMs,
          retryMax,
          circuitBreakerEnabled,
          failureThreshold,
          cooldownSec,
          rateLimitEnabled,
          rateLimitWindowSec,
          rateLimitMax,
          status,
          tenantId: null,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('workflow_connectors_id_seq', GREATEST((SELECT MAX(id) FROM workflow_connectors), 1))`,
  );
  logger.info('  ✔ Workflow connectors seeded (onConflictDoNothing)');

  // ── 规则中心决策表（数据来源：@zenith/shared SEED_DECISION_TABLES）──────────────
  await db
    .insert(ruleDecisionTables)
    .overridingSystemValue()
    .values(
      SEED_DECISION_TABLES.map(({ id, key, name, description, hitPolicy, inputs, outputs, rules }) => ({
        id,
        key,
        name,
        description,
        hitPolicy,
        inputs,
        outputs,
        rules,
        tenantId: null,
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('rule_decision_tables_id_seq', GREATEST((SELECT MAX(id) FROM rule_decision_tables), 1))`,
  );
  logger.info('  ✔ Decision tables seeded (onConflictDoNothing)');

  // ── 规则中心决策流（数据来源：@zenith/shared SEED_DECISION_FLOWS）──────────────
  await db
    .insert(ruleDecisionFlows)
    .overridingSystemValue()
    .values(
      SEED_DECISION_FLOWS.map(({ id, key, name, description, steps }) => ({
        id,
        key,
        name,
        description,
        steps,
        tenantId: null,
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('rule_decision_flows_id_seq', GREATEST((SELECT MAX(id) FROM rule_decision_flows), 1))`,
  );
  logger.info('  ✔ Decision flows seeded (onConflictDoNothing)');

  // ── 规则中心名单库（数据来源：@zenith/shared SEED_RULE_LISTS / SEED_RULE_LIST_ITEMS）─
  await db
    .insert(ruleLists)
    .overridingSystemValue()
    .values(
      SEED_RULE_LISTS.map(({ id, key, name, type, description, status }) => ({
        id,
        key,
        name,
        type,
        description,
        status,
        tenantId: null,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('rule_lists_id_seq', GREATEST((SELECT MAX(id) FROM rule_lists), 1))`);
  await db
    .insert(ruleListItems)
    .overridingSystemValue()
    .values(
      SEED_RULE_LIST_ITEMS.map(({ id, listId, value, label, matchMode, expiresAt, remark }) => ({
        id,
        listId,
        value,
        label,
        matchMode,
        expiresAt: expiresAt ? new Date(expiresAt) : null,
        remark,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('rule_list_items_id_seq', GREATEST((SELECT MAX(id) FROM rule_list_items), 1))`);
  logger.info('  ✔ Rule lists seeded (onConflictDoNothing)');

  // ── 规则中心评分卡（数据来源：@zenith/shared SEED_RULE_SCORECARDS）──────────────
  await db
    .insert(ruleScorecards)
    .overridingSystemValue()
    .values(
      SEED_RULE_SCORECARDS.map(({ id, key, name, description, baseScore, variables, grades }) => ({
        id,
        key,
        name,
        description,
        baseScore,
        variables,
        grades,
        tenantId: null,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('rule_scorecards_id_seq', GREATEST((SELECT MAX(id) FROM rule_scorecards), 1))`);
  logger.info('  ✔ Rule scorecards seeded (onConflictDoNothing)');

  // ── 流程内置模板（数据来源：@zenith/shared SEED_WORKFLOW_TEMPLATES）──────────
  // builtin=true 系统模板，tenantId 留空（平台级），供「从模板新建」直接克隆为草稿。
  await db
    .insert(workflowTemplates)
    .overridingSystemValue()
    .values(
      SEED_WORKFLOW_TEMPLATES.map(
        ({
          id,
          name,
          code,
          description,
          categoryName,
          icon,
          color,
          flowData,
          formSchema,
          sort,
          builtin,
          tenantId,
        }) => ({
          id,
          name,
          code,
          description,
          categoryName,
          icon,
          color,
          flowData,
          formSchema,
          sort,
          builtin,
          tenantId,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('workflow_templates_id_seq', GREATEST((SELECT MAX(id) FROM workflow_templates), 1))`,
  );
  logger.info('  ✔ Workflow templates seeded (onConflictDoNothing)');
}
