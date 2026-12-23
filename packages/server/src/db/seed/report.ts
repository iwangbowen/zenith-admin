import { and, eq, isNull, inArray, like, sql } from 'drizzle-orm';
import type { WorkflowFlowData } from '@zenith/shared/workflow';
import { SEED_ACCESS_REQUEST_PRINT_TEMPLATE } from '@zenith/shared/seed';
import { workflowDefinitionVersions } from '../schema/workflow';
import {
  workflowDefinitions,
  reportDatasources,
  reportDatasets,
  reportDashboards,
  reportPrintTemplates,
  reportFolders,
  reportEnvironments,
  reportMetrics,
  reportDqRules,
  reportQueryQuotas,
  reportSlaRules,
  reportAssetTemplates,
  reportFillTemplates,
} from '../schema';
import logger from '../../lib/logger';
import {
  SEED_WORKFLOW_DEFINITIONS,
  SEED_REPORT_DATASOURCES,
  SEED_REPORT_DATASETS,
  SEED_REPORT_DASHBOARDS,
  SEED_REPORT_PRINT_TEMPLATES,
  SEED_REPORT_FOLDERS,
  SEED_REPORT_ENVIRONMENTS,
  SEED_REPORT_METRICS,
  SEED_REPORT_DQ_RULES,
  SEED_REPORT_QUERY_QUOTAS,
  SEED_REPORT_SLA_RULES,
  SEED_REPORT_ASSET_TEMPLATES,
  SEED_REPORT_FILL_TEMPLATES,
} from '@zenith/shared/seed';
import type { SeedContext } from './context';

export async function seedReport(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  const adminUser = ctx.adminUser;
  // ─── 报表中心示例数据（数据来源：@zenith/shared SEED_REPORT_*）──────────────
  await db
    .insert(reportFolders)
    .overridingSystemValue()
    .values(
      SEED_REPORT_FOLDERS.map(({ id, tenantId, parentId, name, resourceType, sort, status }) => ({
        id,
        tenantId,
        parentId,
        name,
        resourceType,
        ownerId: adminUser?.id ?? null,
        sort,
        status,
      })),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('report_folders_id_seq', GREATEST((SELECT MAX(id) FROM report_folders), 1))`);

  await db
    .insert(reportEnvironments)
    .overridingSystemValue()
    .values(
      SEED_REPORT_ENVIRONMENTS.map(
        ({ id, tenantId, code, name, kind, description, baseUrl, config, isDefault, status }) => ({
          id,
          tenantId,
          code,
          name,
          kind,
          description,
          baseUrl,
          config,
          isDefault,
          status,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('report_environments_id_seq', GREATEST((SELECT MAX(id) FROM report_environments), 1))`,
  );

  await db
    .insert(reportDatasources)
    .overridingSystemValue()
    .values(
      SEED_REPORT_DATASOURCES.map(({ id, name, type, config, status, remark }) => ({
        id,
        name,
        type,
        config,
        status,
        remark,
      })),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('report_datasources_id_seq', GREATEST((SELECT MAX(id) FROM report_datasources), 1))`,
  );

  await db
    .insert(reportDatasets)
    .overridingSystemValue()
    .values(
      SEED_REPORT_DATASETS.map(
        ({ id, name, datasourceId, type, content, fields, params, computedFields, cacheTtl, status, remark }) => ({
          id,
          name,
          datasourceId,
          type,
          content,
          fields,
          params,
          computedFields,
          cacheTtl,
          status,
          remark,
        }),
      ),
    )
    .onConflictDoUpdate({
      target: reportDatasets.id,
      set: {
        content: sql`excluded.content`,
        fields: sql`excluded.fields`,
        params: sql`excluded.params`,
        computedFields: sql`excluded.computed_fields`,
        cacheTtl: sql`excluded.cache_ttl`,
        updatedAt: new Date(),
      },
    });
  await db.execute(sql`SELECT setval('report_datasets_id_seq', GREATEST((SELECT MAX(id) FROM report_datasets), 1))`);

  await db
    .insert(reportDashboards)
    .overridingSystemValue()
    .values(
      SEED_REPORT_DASHBOARDS.map(({ id, name, layout, canvasLayout, widgets, filters, config, status, remark }) => ({
        id,
        name,
        layout,
        canvasLayout,
        widgets,
        filters,
        config,
        status,
        remark,
      })),
    )
    .onConflictDoUpdate({
      target: reportDashboards.id,
      set: {
        layout: sql`excluded.layout`,
        canvasLayout: sql`excluded.canvas_layout`,
        widgets: sql`excluded.widgets`,
        filters: sql`excluded.filters`,
        config: sql`excluded.config`,
        updatedAt: new Date(),
      },
    });
  await db.execute(
    sql`SELECT setval('report_dashboards_id_seq', GREATEST((SELECT MAX(id) FROM report_dashboards), 1))`,
  );

  await db
    .insert(reportPrintTemplates)
    .overridingSystemValue()
    .values(
      SEED_REPORT_PRINT_TEMPLATES.map(({ id, name, datasetId, content, params, pageConfig, status, remark }) => ({
        id,
        name,
        datasetId,
        content,
        params,
        pageConfig,
        status,
        remark,
      })),
    )
    .onConflictDoUpdate({
      target: reportPrintTemplates.id,
      set: {
        content: sql`excluded.content`,
        params: sql`excluded.params`,
        pageConfig: sql`excluded.page_config`,
        updatedAt: new Date(),
      },
    });
  await db.execute(
    sql`SELECT setval('report_print_templates_id_seq', GREATEST((SELECT MAX(id) FROM report_print_templates), 1))`,
  );

  // Only claim unowned built-in rows. Existing production ownership/folder placement is preserved.
  if (adminUser) {
    await db
      .update(reportDatasources)
      .set({ ownerId: adminUser.id, folderId: 1 })
      .where(
        and(
          inArray(
            reportDatasources.id,
            SEED_REPORT_DATASOURCES.map((row) => row.id),
          ),
          isNull(reportDatasources.ownerId),
          isNull(reportDatasources.folderId),
        ),
      );
    await db
      .update(reportDatasets)
      .set({ ownerId: adminUser.id, folderId: 2 })
      .where(
        and(
          inArray(
            reportDatasets.id,
            SEED_REPORT_DATASETS.map((row) => row.id),
          ),
          isNull(reportDatasets.ownerId),
          isNull(reportDatasets.folderId),
        ),
      );
    await db
      .update(reportDashboards)
      .set({ ownerId: adminUser.id, folderId: 3 })
      .where(
        and(
          inArray(
            reportDashboards.id,
            SEED_REPORT_DASHBOARDS.map((row) => row.id),
          ),
          isNull(reportDashboards.ownerId),
          isNull(reportDashboards.folderId),
        ),
      );
    await db
      .update(reportPrintTemplates)
      .set({ ownerId: adminUser.id, folderId: 5 })
      .where(
        and(
          inArray(
            reportPrintTemplates.id,
            SEED_REPORT_PRINT_TEMPLATES.map((row) => row.id),
          ),
          isNull(reportPrintTemplates.ownerId),
          isNull(reportPrintTemplates.folderId),
        ),
      );
  }

  // 先初始化示例报表的固定 ID，再用正常序列创建流程的实体打印模板。
  await db.transaction(async (tx) => {
    const seedIds = SEED_WORKFLOW_DEFINITIONS.map((seed) => seed.id);
    const existingIds = new Set(
      (
        await tx
          .select({ id: workflowDefinitions.id })
          .from(workflowDefinitions)
          .where(inArray(workflowDefinitions.id, seedIds))
      ).map((row) => row.id),
    );
    let pinWorkflowNumbering:
      | (typeof import('../../services/workflow/workflow-numbering.service'))['pinWorkflowNumbering']
      | null = null;
    for (const seed of SEED_WORKFLOW_DEFINITIONS) {
      if (existingIds.has(seed.id)) continue;
      const { id, name, description, initiatorScopeType, formType, customForm, status, version, tenantId } = seed;
      pinWorkflowNumbering ??= (await import('../../services/workflow/workflow-numbering.service'))
        .pinWorkflowNumbering;
      const flowData = await pinWorkflowNumbering(tx, {
        id,
        tenantId,
        formId: null,
        formType,
        customForm,
        flowData: seed.flowData as unknown as WorkflowFlowData,
      });
      const [created] = await tx
        .insert(workflowDefinitions)
        .overridingSystemValue()
        .values({
          id,
          name,
          description,
          initiatorScopeType,
          flowData,
          formType,
          customForm,
          status,
          version,
          tenantId,
        })
        .onConflictDoNothing()
        .returning({ id: workflowDefinitions.id });
      if (!created) continue;

      const printSeed = SEED_ACCESS_REQUEST_PRINT_TEMPLATE;
      if (id === printSeed.entityRefId) {
        const candidates = await tx
          .select()
          .from(reportPrintTemplates)
          .where(and(isNull(reportPrintTemplates.tenantId), like(reportPrintTemplates.name, `${printSeed.name}%`)));
        const existing = candidates.find(
          (template) =>
            template.name === printSeed.name &&
            template.sourceType === printSeed.sourceType &&
            template.entityKind === printSeed.entityKind &&
            template.entityRefId === id &&
            template.status === 'enabled' &&
            (template.content.grid || template.content.sheets?.length),
        );
        let template = existing;
        if (!template) {
          const takenNames = new Set(candidates.map((candidate) => candidate.name));
          let templateName = printSeed.name;
          for (let suffix = 1; takenNames.has(templateName); suffix += 1) {
            templateName = `${printSeed.name}（内置 ${suffix}）`;
          }
          [template] = await tx
            .insert(reportPrintTemplates)
            .values({ ...printSeed, name: templateName, ownerId: adminUser?.id ?? null })
            .returning();
        }
        await tx
          .update(workflowDefinitions)
          .set({ printTemplateId: template.id })
          .where(eq(workflowDefinitions.id, id));
      }
      if (status === 'published') {
        await tx.insert(workflowDefinitionVersions).values({
          definitionId: id,
          version,
          name,
          description,
          flowData,
          formId: null,
          formType,
          customForm,
          formSchema: null,
          tenantId,
        });
      }
    }
  });
  await db.execute(
    sql`SELECT setval('workflow_definitions_id_seq', GREATEST((SELECT MAX(id) FROM workflow_definitions), 1))`,
  );
  logger.info('  ✔ Workflow definitions seeded (onConflictDoNothing)');

  await db
    .insert(reportMetrics)
    .overridingSystemValue()
    .values(
      SEED_REPORT_METRICS.map(
        ({
          id,
          tenantId,
          folderId,
          code,
          name,
          description,
          type,
          datasetId,
          sourceField,
          formula,
          aggregate,
          dimensions,
          timeField,
          unit,
          format,
          caliber,
          lifecycleStatus,
          revision,
          publishedSnapshot,
          publishedAt,
          publishedBy,
          deprecatedAt,
          deprecatedBy,
          deprecationReason,
        }) => ({
          id,
          tenantId,
          folderId,
          ownerId: adminUser?.id ?? null,
          code,
          name,
          description,
          type,
          datasetId,
          sourceField,
          formula,
          aggregate,
          dimensions,
          timeField,
          unit,
          format,
          caliber,
          lifecycleStatus,
          revision,
          publishedSnapshot,
          publishedAt: publishedAt ? new Date(publishedAt) : null,
          publishedBy: publishedBy == null ? null : (adminUser?.id ?? null),
          deprecatedAt: deprecatedAt ? new Date(deprecatedAt) : null,
          deprecatedBy,
          deprecationReason,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('report_metrics_id_seq', GREATEST((SELECT MAX(id) FROM report_metrics), 1))`);

  await db
    .insert(reportDqRules)
    .overridingSystemValue()
    .values(
      SEED_REPORT_DQ_RULES.map(
        ({ id, tenantId, datasetId, name, type, field, severity, config, cron, timezone, enabled }) => ({
          id,
          tenantId,
          datasetId,
          name,
          type,
          field,
          severity,
          config,
          cron,
          timezone,
          enabled,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('report_dq_rules_id_seq', GREATEST((SELECT MAX(id) FROM report_dq_rules), 1))`);

  await db
    .insert(reportQueryQuotas)
    .overridingSystemValue()
    .values(
      SEED_REPORT_QUERY_QUOTAS.map(
        ({
          id,
          tenantId,
          scope,
          userId,
          maxConcurrent,
          dailyQueryLimit,
          dailyRowLimit,
          dailyByteLimit,
          dailyCostLimit,
          resetTimezone,
          enabled,
        }) => ({
          id,
          tenantId,
          scope,
          userId,
          maxConcurrent,
          dailyQueryLimit,
          dailyRowLimit,
          dailyByteLimit,
          dailyCostLimit,
          resetTimezone,
          enabled,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('report_query_quotas_id_seq', GREATEST((SELECT MAX(id) FROM report_query_quotas), 1))`,
  );

  await db
    .insert(reportSlaRules)
    .overridingSystemValue()
    .values(
      SEED_REPORT_SLA_RULES.map(
        ({
          id,
          tenantId,
          datasetId,
          name,
          type,
          targetValue,
          warningValue,
          windowMinutes,
          cron,
          timezone,
          severity,
          channels,
          recipients,
          webhookUrl,
          silenceMins,
          enabled,
        }) => ({
          id,
          tenantId,
          datasetId,
          name,
          type,
          targetValue,
          warningValue,
          windowMinutes,
          cron,
          timezone,
          severity,
          channels,
          recipients,
          webhookUrl,
          silenceMins,
          enabled,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(sql`SELECT setval('report_sla_rules_id_seq', GREATEST((SELECT MAX(id) FROM report_sla_rules), 1))`);

  await db
    .insert(reportAssetTemplates)
    .overridingSystemValue()
    .values(
      SEED_REPORT_ASSET_TEMPLATES.map(
        ({
          id,
          tenantId,
          folderId,
          code,
          name,
          type,
          description,
          content,
          previewFileId,
          version,
          usageCount,
          status,
        }) => ({
          id,
          tenantId,
          folderId,
          ownerId: adminUser?.id ?? null,
          code,
          name,
          type,
          description,
          content,
          previewFileId,
          version,
          usageCount,
          status,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('report_asset_templates_id_seq', GREATEST((SELECT MAX(id) FROM report_asset_templates), 1))`,
  );

  await db
    .insert(reportFillTemplates)
    .overridingSystemValue()
    .values(
      SEED_REPORT_FILL_TEMPLATES.map(
        ({
          id,
          tenantId,
          folderId,
          code,
          name,
          description,
          formSchema,
          publishedSchema,
          publishedRevision,
          workflowDefinitionId,
          needReview,
          generatedDatasetId,
          status,
          revision,
          publishedAt,
          publishedBy,
        }) => ({
          id,
          tenantId,
          folderId,
          ownerId: adminUser?.id ?? null,
          code,
          name,
          description,
          formSchema,
          publishedSchema,
          publishedRevision,
          workflowDefinitionId,
          needReview,
          generatedDatasetId,
          status,
          revision,
          publishedAt: publishedAt ? new Date(publishedAt) : null,
          publishedBy: publishedBy == null ? null : (adminUser?.id ?? null),
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('report_fill_templates_id_seq', GREATEST((SELECT MAX(id) FROM report_fill_templates), 1))`,
  );
  logger.info('  ✔ Report center seeded');
}
