/** CMS 静态文件存储读写与孤儿回收（原 cms-static.service.ts）。 */
import path from 'node:path';
import fs from 'node:fs/promises';
import { cmsGenerationContext } from '../cms-generation-context';
import { recordCmsPublishArtifact } from '../cms-publish-artifact-tracker';
import { cmsBuildArtifactFile, ensureCmsBuildArtifactDirectory } from '../cms-release-build-artifacts';
import { assertCmsStaticWriteFence } from '../cms-site-publish-lock.service';
import { CMS_STATIC_ROOT, isStrictlyWithin, pathToStaticFile, resolveStaticFile, siteStaticDir } from '../cms-static-path';
import { AsyncLocalStorage } from 'node:async_hooks';

export async function readStaticFile(siteCode: string, relPath: string): Promise<string | null> {
  const abs = resolveStaticFile(siteCode, relPath);
  if (!abs) return null;
  try {
    return await fs.readFile(abs, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Check the database owner of a static path before serving a stale artifact.
 * A publish worker may be delayed or failed, so disk presence alone is not a
 * public-visibility decision.
 */

export async function writeStaticFile(siteCode: string, relPath: string, html: string): Promise<void> {
  const generation = cmsGenerationContext();
  if (generation?.candidate) await cmsBuildArtifactFile(siteCode, generation.generationId, relPath);
  const abs = resolveStaticFile(siteCode, relPath);
  if (!abs) return;
  await ensureCmsBuildArtifactDirectory(abs);
  const tmp = `${abs}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  let previous: Buffer | null = null;
  try { previous = await fs.readFile(abs); } catch { /* no previous artifact */ }
  let renamed = false;
  try {
    await fs.writeFile(tmp, html, 'utf8');
    await assertCmsStaticWriteFence();
   await fs.rename(tmp, abs);
    renamed = true;
    buildWriteCollector.getStore()?.add(normalizeStaticRelPath(relPath));
    targetWriteCollector.getStore()?.add(normalizeStaticRelPath(relPath));
    await recordCmsPublishArtifact({ relPath, status: 'generated', content: html });
 } catch (error) {
   await fs.rm(tmp, { force: true }).catch(() => undefined);
    if (renamed) {
      if (previous) await fs.writeFile(abs, previous).catch(() => undefined);
      else await fs.rm(abs, { force: true }).catch(() => undefined);
    }
   await recordCmsPublishArtifact({
      relPath,
      status: 'failed',
      error: error instanceof Error ? error.message : '写入静态产物失败',
    }).catch(() => undefined);
    throw error;
  }
}

export async function deleteStaticFile(siteCode: string, relPath: string): Promise<boolean> {
  const abs = resolveStaticFile(siteCode, relPath);
  if (!abs) return false;
  let previous: Buffer | null = null;
  let removed = false;
  try {
    try {
      previous = await fs.readFile(abs);
      await fs.lstat(abs);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    await assertCmsStaticWriteFence();
    await fs.rm(abs, { force: true });
    removed = true;
    await recordCmsPublishArtifact({ relPath, status: 'deleted' });
    return true;
  } catch (error) {
    if (removed && previous) await fs.writeFile(abs, previous).catch(() => undefined);
    await recordCmsPublishArtifact({
      relPath,
      status: 'failed',
      error: error instanceof Error ? error.message : '删除静态产物失败',
    }).catch(() => undefined);
    throw error;
  }
}

/** 清空站点静态目录（全量重建前调用） */
export async function clearSiteStatic(siteCode: string): Promise<void> {
  const dir = siteStaticDir(siteCode);
  if (!isStrictlyWithin(CMS_STATIC_ROOT, dir)) throw new Error('CMS 站点静态目录越界');
  await assertCmsStaticWriteFence();
  await fs.rm(dir, { recursive: true, force: true });
}

// ─── 孤儿产物清扫（全量重建的 mark & sweep）─────────────────────────────────────
/**
 * 本次构建写入的相对路径集合。
 *
 * 用 AsyncLocalStorage 而非层层透传：写文件散落在 writeRenderedPath / regenerateChannelPages /
 * refreshHomeStatic 等多个 helper 中，透传参数既啰嗦又容易漏，漏一处就会把有效产物
 * 误判成孤儿删掉。与 cms-publish-artifact-tracker 采用同一模式，且天然按调用栈隔离，
 * 多站点/并发构建互不串扰。
 */
export const buildWriteCollector = new AsyncLocalStorage<Set<string>>();
export const targetWriteCollector = new AsyncLocalStorage<Set<string>>();

/**
 * 统一成磁盘上的实际相对路径，供集合比对。
 *
 * 必须复用 `pathToStaticFile`：写入侧记的是 URL 形态（`news/`、``），
 * 磁盘上却是 `news/index.html`、`index.html`。只做斜杠归一会让首页/栏目页
 * 在集合里查不到，被当成孤儿全部删掉。
 */
export function normalizeStaticRelPath(relPath: string): string {
  try {
    return pathToStaticFile(relPath).replaceAll('\\', '/');
  } catch {
    return relPath.replaceAll('\\', '/').replace(/^\/+/, '');
  }
}

/** 递归列出站点静态目录下的全部文件（返回归一化相对路径） */
export async function listSiteStaticFiles(dir: string, prefix = ''): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...await listSiteStaticFiles(path.join(dir, entry.name), rel));
    else if (entry.isFile()) files.push(rel);
  }
  return files;
}

/** 自底向上删除空目录（清扫后残留的空壳目录，如改归档规则后的旧年份目录） */
export async function removeEmptyDirs(dir: string): Promise<void> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isDirectory()) await removeEmptyDirs(path.join(dir, entry.name));
  }
  const rest = await fs.readdir(dir).catch(() => ['keep']);
  if (rest.length === 0) await fs.rmdir(dir).catch(() => undefined);
}

/**
 * 清扫孤儿产物：删除站点静态目录下本次全量构建未写入的文件。
 *
 * 只在「未断点续跑、且完整跑完」的整站重建后调用 —— 续跑/取消时 kept 集合不完整，
 * 清扫会误删有效产物。删除走 deleteStaticFile，因此同样受发布围栏保护并留下 deleted 产物记录。
 */
export async function pruneOrphanStaticFiles(siteCode: string, kept: ReadonlySet<string>): Promise<number> {
  const dir = siteStaticDir(siteCode);
  if (!isStrictlyWithin(CMS_STATIC_ROOT, dir)) throw new Error('CMS 站点静态目录越界');
  // 入参可能混用 URL 形态（`news/`）与磁盘形态（`news/index.html`），统一归一后再比对
  const keptFiles = new Set([...kept].map(normalizeStaticRelPath));
  const existing = await listSiteStaticFiles(dir);
  let removed = 0;
  for (const relPath of existing) {
    // 主题样式资产由渲染管线按内容指纹管理（_assets/theme.{hash}.css），不属于页面产物清单
    if (relPath.startsWith('_assets/')) continue;
    if (keptFiles.has(relPath)) continue;
    if (await deleteStaticFile(siteCode, relPath)) removed += 1;
  }
  if (removed > 0) await removeEmptyDirs(dir);
  return removed;
}

// ─── sitemap / robots ─────────────────────────────────────────────────────────
/** 生成站点 sitemap.xml 或分片（首页 + 栏目首屏 + 已发布内容）。 */
