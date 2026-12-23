import { aiPromptTemplates } from '../schema';
import { sql } from 'drizzle-orm';
import logger from '../../lib/logger';
import { SEED_AI_PROMPT_TEMPLATES } from '@zenith/shared/seed';
import type { SeedContext } from './context';

export async function seedAiPromptTemplates(ctx: SeedContext): Promise<void> {
  const { db } = ctx;
  // ─── AI 提示词模板内置预设（数据来源：@zenith/shared SEED_AI_PROMPT_TEMPLATES）─────
  await db
    .insert(aiPromptTemplates)
    .overridingSystemValue()
    .values(
      SEED_AI_PROMPT_TEMPLATES.map(
        ({ id, name, content, description, category, scope, userId, isBuiltin, sort, isEnabled }) => ({
          id,
          name,
          content,
          description,
          category,
          scope,
          userId,
          isBuiltin,
          sort,
          isEnabled,
        }),
      ),
    )
    .onConflictDoNothing();
  await db.execute(
    sql`SELECT setval('ai_prompt_templates_id_seq', GREATEST((SELECT MAX(id) FROM ai_prompt_templates), 1))`,
  );
  logger.info('  ✔ AI prompt templates seeded (onConflictDoNothing)');
}
