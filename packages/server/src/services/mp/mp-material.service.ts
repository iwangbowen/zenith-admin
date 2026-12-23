import { and, eq, inArray, sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { mpMaterialContract, mpMaterialSchema, type MpMaterialType } from '@zenith/shared/mp';
import { db } from '../../db';
import { mpMaterials } from '../../db/schema';
import { defineCrudService } from '../../lib/crud-service';
import { entityMapper } from '../../lib/entity-map';
import { keywordCondition } from '../../lib/where-helpers';
import { ensureMpAccountExists } from './mp-account.service';
import { batchGetWechatMaterials, deleteWechatMaterial, uploadWechatMaterial } from '../../lib/wechat';
import { mapWechatError } from '../../lib/wechat-error';
import logger from '../../lib/logger';

export const mapMpMaterial = entityMapper(mpMaterialSchema);

const mpMaterialCrud = defineCrudService(mpMaterialContract, {
  table: mpMaterials,
  map: mapMpMaterial,
  notFound: '素材不存在',
  tenant: true,
  list: (q) => ({
    where: [
      eq(mpMaterials.accountId, q.accountId),
      q.type ? eq(mpMaterials.type, q.type) : undefined,
      keywordCondition(q.keyword, [mpMaterials.name], 'ilike'),
    ],
    orderBy: [mpMaterials.id],
  }),
  create: {
    before: async (data) => {
      await ensureMpAccountExists(data.accountId);
    },
  },
  update: {
    toRow: (data) => ({ name: data.name }),
  },
  remove: {
    before: async (row) => {
      if (!row.wechatMediaId) return;
      try {
        const account = await ensureMpAccountExists(row.accountId);
        await deleteWechatMaterial(account, row.wechatMediaId);
      } catch (err) {
        logger.warn(`[mp-material] 微信端素材删除失败（已忽略）: ${(err as Error).message}`);
      }
    },
  },
});

export async function listMpMaterials(q: Parameters<typeof mpMaterialCrud.list>[0]) {
  await ensureMpAccountExists(q.accountId);
  return mpMaterialCrud.list(q);
}

export const mpMaterialService = { ...mpMaterialCrud, list: listMpMaterials };

export const {
  ensure: ensureMpMaterialExists,
  create: createMpMaterial,
  update: updateMpMaterial,
  remove: deleteMpMaterial,
} = mpMaterialCrud;

export const getMpMaterialBeforeAudit = mpMaterialCrud.get;

/** 素材大小上限（与微信永久素材限制对齐，防超大包先全量入内存） */
const MATERIAL_SIZE_LIMITS: Record<string, number> = {
  image: 10 * 1024 * 1024,
  voice: 2 * 1024 * 1024,
  video: 10 * 1024 * 1024,
  thumb: 64 * 1024,
};

/** 上传前文件嗅探：按内容识别真实类型并与声明类型比对（沙箱短路也在此之后拦截） */
async function assertMaterialFile(file: Blob, type: MpMaterialType): Promise<void> {
  const limit = MATERIAL_SIZE_LIMITS[type] ?? MATERIAL_SIZE_LIMITS.image;
  if (file.size > limit) {
    const readable =
      limit >= 1024 * 1024 ? `${Math.round((limit / 1024 / 1024) * 10) / 10}MB` : `${Math.round(limit / 1024)}KB`;
    throw new HTTPException(400, { message: `素材文件超过大小上限（${readable}）` });
  }
  if (file.size === 0) throw new HTTPException(400, { message: '素材文件不能为空' });
  const head = Buffer.from(await file.slice(0, 4100).arrayBuffer());
  // 惰性加载：file-type 模块图（含 strtok3 等解码器）仅上传素材时用到
  const { fileTypeFromBuffer } = await import('file-type');
  const detected = await fileTypeFromBuffer(head);
  const expectedMimePrefix = type === 'image' || type === 'thumb' ? 'image/' : type === 'voice' ? 'audio/' : 'video/';
  if (detected && !detected.mime.startsWith(expectedMimePrefix)) {
    throw new HTTPException(400, { message: '素材文件内容与所选类型不符' });
  }
  if (!detected && type === 'image') {
    throw new HTTPException(400, { message: '无法识别图片文件内容' });
  }
}

/** 上传二进制素材到微信永久素材库，并登记本地。 */
export async function uploadMpMaterial(
  accountId: number,
  type: MpMaterialType,
  file: Blob,
  filename: string,
  name: string,
  videoMeta?: { title: string; introduction: string },
) {
  const account = await ensureMpAccountExists(accountId);
  await assertMaterialFile(file, type);
  let result;
  try {
    result = await uploadWechatMaterial(account, type, file, filename, videoMeta);
  } catch (err) {
    return mapWechatError(err);
  }
  const [row] = await db
    .insert(mpMaterials)
    .values({
      accountId,
      type,
      name: name || filename,
      wechatMediaId: result.mediaId,
      url: result.url,
      fileSize: file.size,
      tenantId: account.tenantId,
    })
    .returning();
  return mapMpMaterial(row);
}

export async function syncMpMaterials(
  accountId: number,
): Promise<{ success: boolean; created: number; updated: number; total: number }> {
  const account = await ensureMpAccountExists(accountId);
  const tenantId = account.tenantId;
  const types = ['image', 'voice', 'video'] as const;
  const PAGE = 20;
  let created = 0;
  let updated = 0;
  let total = 0;
  try {
    for (const type of types) {
      let offset = 0;
      for (;;) {
        const { total: typeTotal, items } = await batchGetWechatMaterials(account, type, offset, PAGE);
        total += items.length;
        // 页内按 media_id 去重，避免同一批 upsert 两次命中同一行
        const uniqueItems = [...new Map(items.filter((i) => i.media_id).map((i) => [i.media_id, i])).values()];
        if (uniqueItems.length > 0) {
          const mediaIds = uniqueItems.map((i) => i.media_id);
          const existing = await db
            .select({ wechatMediaId: mpMaterials.wechatMediaId })
            .from(mpMaterials)
            .where(and(eq(mpMaterials.accountId, accountId), inArray(mpMaterials.wechatMediaId, mediaIds)));
          const existingSet = new Set(existing.map((r) => r.wechatMediaId));
          // 单条多行 upsert：以 (accountId, wechatMediaId) 部分唯一索引为冲突目标，替代逐条查重+写入
          await db
            .insert(mpMaterials)
            .values(
              uniqueItems.map((item) => ({
                accountId,
                type,
                name: item.name || '未命名素材',
                wechatMediaId: item.media_id,
                url: item.url ?? null,
                tenantId,
              })),
            )
            .onConflictDoUpdate({
              target: [mpMaterials.accountId, mpMaterials.wechatMediaId],
              targetWhere: sql`${mpMaterials.wechatMediaId} is not null`,
              set: { name: sql`excluded.name`, url: sql`excluded.url` },
            });
          const newCount = mediaIds.filter((id) => !existingSet.has(id)).length;
          created += newCount;
          updated += mediaIds.length - newCount;
        }
        offset += items.length;
        if (items.length < PAGE || offset >= typeTotal) break;
      }
    }
  } catch (err) {
    mapWechatError(err);
  }
  return { success: true, created, updated, total };
}
