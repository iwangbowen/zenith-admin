/**
 * CMS 检索分词与 tsvector 表达式的纯逻辑/进程级词典状态。
 *
 * 与完整搜索服务拆开：seed 与内容写入只需要构造 `contentSearchVector`，
 * 不应因此把站点 / 栏目 / 链接解析等完整搜索服务依赖图带入启动模块图。
 */
import { sql, eq, type SQL } from 'drizzle-orm';
import { createRequire } from 'node:module';
import type { Jieba } from '@node-rs/jieba';
import { db } from '../../db';
import { cmsContents, cmsSearchWords } from '../../db/schema';
import { buildWhere } from '../../lib/where-helpers';
import logger from '../../lib/logger';
import { escapeHtml, escapeRegExp } from '@zenith/shared/core';
import { loadCmsExtensionWords, normalizeCmsSearchDictionaryWord } from './cms-search-dictionary';
import { cmsGenerationContext } from './cms-generation-context';

// ─── 分词器（进程级单例，加载默认词典 + DB 自定义词典）─────────────────────────
// 与启动图解耦：@node-rs/jieba 原生模块与大词典只在首次分词/词典加载时构造。
const require = createRequire(import.meta.url);
let jiebaRuntime:
  | { Jieba: typeof import('@node-rs/jieba').Jieba; dict: typeof import('@node-rs/jieba/dict.js').dict }
  | undefined;
function loadJiebaRuntime() {
  if (!jiebaRuntime) {
    jiebaRuntime = {
      Jieba: (require('@node-rs/jieba') as typeof import('@node-rs/jieba')).Jieba,
      dict: (require('@node-rs/jieba/dict.js') as typeof import('@node-rs/jieba/dict.js')).dict,
    };
  }
  return jiebaRuntime;
}
function createJieba(): Jieba {
  const { Jieba: JiebaRuntime, dict } = loadJiebaRuntime();
  return JiebaRuntime.withDict(dict);
}
const jiebaBySite = new Map<string, Jieba>();
const stopWordsBySite = new Map<string, Set<string>>();
const synonymsBySite = new Map<string, Map<string, string[]>>();
const dictionaryKey = (siteId: number) => `${cmsGenerationContext()?.generationId ?? 'working'}:${siteId}`;
let defaultJieba: Jieba | null = null;

/** Candidate dictionaries are rehydrated on demand after activation; completed builds need not retain them. */
export function releaseCmsGenerationSearchDictionary(generationId: number): void {
  const prefix = `${generationId}:`;
  for (const key of jiebaBySite.keys()) {
    if (!key.startsWith(prefix)) continue;
    jiebaBySite.delete(key);
    stopWordsBySite.delete(key);
    synonymsBySite.delete(key);
  }
}

function getJieba(siteId?: number): Jieba {
  if (siteId && jiebaBySite.has(dictionaryKey(siteId))) return jiebaBySite.get(dictionaryKey(siteId))!;
  if (!defaultJieba) defaultJieba = createJieba();
  return defaultJieba;
}

/**
 * 从 DB 为每个站点重建独立词典；逐词加载隔离坏词，停用词单独维护。
 * 启动时与词典 CRUD 后调用。
 */
export async function reloadCmsSearchDict(siteId?: number): Promise<number> {
  const rows = await db
    .select()
    .from(cmsSearchWords)
    .where(buildWhere(eq(cmsSearchWords.status, 'enabled'), ...(siteId ? [eq(cmsSearchWords.siteId, siteId)] : [])));
  const grouped = new Map<number, typeof rows>();
  for (const row of rows) grouped.set(row.siteId, [...(grouped.get(row.siteId) ?? []), row]);
  if (siteId && !grouped.has(siteId)) grouped.set(siteId, []);
  if (!siteId) {
    jiebaBySite.clear();
    stopWordsBySite.clear();
    synonymsBySite.clear();
  }
  let accepted = 0;
  for (const [targetSiteId, siteRows] of grouped) {
    const jieba = createJieba();
    const extensions = siteRows
      .filter((row) => row.type === 'extension')
      .flatMap((row) => [row, ...(row.synonyms ?? []).map((word) => ({ ...row, word }))]);
    const synonyms = new Map<string, string[]>();
    for (const row of siteRows.filter((item) => item.type === 'extension')) {
      const group = [...new Set([row.word, ...(row.synonyms ?? [])].map((word) => word.toLowerCase()))];
      for (const term of group)
        synonyms.set(
          term,
          [...new Set([...(synonyms.get(term) ?? []), ...group.filter((word) => word !== term)])].slice(0, 20),
        );
    }
    synonymsBySite.set(dictionaryKey(targetSiteId), synonyms);
    const loadedExtensions = loadCmsExtensionWords(jieba, extensions, (row, error) => {
      logger.warn(`[CMS] 站点 ${targetSiteId} 跳过无效扩展词 #${row.id}「${row.word}」`, error);
    });
    jiebaBySite.set(dictionaryKey(targetSiteId), jieba);
    const stopWords = new Set(
      siteRows
        .filter((row) => row.type === 'stop')
        .map((row) => normalizeCmsSearchDictionaryWord(row.word)?.toLowerCase())
        .filter((word): word is string => !!word),
    );
    stopWordsBySite.set(dictionaryKey(targetSiteId), stopWords);
    accepted += loadedExtensions + stopWords.size;
    if (loadedExtensions !== extensions.length) {
      logger.warn(`[CMS] 站点 ${targetSiteId} 扩展词加载 ${loadedExtensions}/${extensions.length}`);
    }
  }
  return accepted;
}

export async function ensureCmsSearchDictionary(siteId: number): Promise<void> {
  if (!jiebaBySite.has(dictionaryKey(siteId))) await reloadCmsSearchDict(siteId);
}

// ─── tsvector 解析器配置（默认 simple=应用层 jieba 分词；可切 zhparser 等 PG 扩展配置）──
export const TSVECTOR_CONFIG = /^[a-z_][a-z0-9_]*$/.test(process.env.CMS_TSVECTOR_CONFIG ?? '')
  ? (process.env.CMS_TSVECTOR_CONFIG as string)
  : 'simple';

/** 当前是否使用应用层分词（simple parser 需要预分词；PG 扩展配置直接吃原文） */
export function usesAppSegmentation(): boolean {
  return TSVECTOR_CONFIG === 'simple';
}

/** 去除 HTML 标签与常见实体，得到纯文本（用于索引与摘要） */
export function stripHtml(html: string | null | undefined): string {
  if (!html) return '';
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

const TOKEN_FILTER = /^[\s\p{P}\p{S}]*$/u;

export function filterCmsSearchTokens(tokens: string[], stopWords: ReadonlySet<string> = new Set()): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const token of tokens) {
    const word = token.trim().toLowerCase();
    if (!word || TOKEN_FILTER.test(word) || stopWords.has(word) || seen.has(word)) continue;
    seen.add(word);
    result.push(word);
  }
  return result;
}

/** 索引分词：cutForSearch 细粒度切分（同时产出复合词与子词），空格连接供 to_tsvector('simple') 使用 */
export function segmentForIndex(text: string | null | undefined, siteId?: number): string {
  const plain = stripHtml(text ?? '');
  if (!plain) return '';
  // 索引正文截断，避免超长文章拖慢写入（tsvector 位置上限 16383）
  const bounded = plain.length > 20000 ? plain.slice(0, 20000) : plain;
  const tokens = getJieba(siteId).cutForSearch(bounded, true);
  const stopWords = siteId ? stopWordsBySite.get(dictionaryKey(siteId)) : undefined;
  return filterCmsSearchTokens(tokens, stopWords).join(' ');
}

/** 查询分词：cut 粗粒度（与索引的细粒度切分配合保证可命中），返回去重 token 数组 */
export function segmentForQuery(keyword: string, siteId?: number): string[] {
  const plain = keyword.trim();
  if (!plain) return [];
  const tokens = getJieba(siteId).cut(plain, true);
  const stopWords = siteId ? stopWordsBySite.get(dictionaryKey(siteId)) : undefined;
  return filterCmsSearchTokens(tokens, stopWords);
}

/**
 * 全文检索匹配条件（`search_vector @@ tsquery`）。
 *
 * 与 `searchCmsContents` 共用同一套分词与 tsquery 构造，避免开放 API 与站内搜索
 * 在同一关键词上给出不同结果集。关键词切不出 token 时返回 null，调用方按「无命中」处理。
 */
export function buildCmsSearchCondition(keyword: string, siteId: number): SQL | null {
  const tokens = segmentForQuery(keyword, siteId);
  if (tokens.length === 0) return null;
  const cfg = sql.raw(`'${TSVECTOR_CONFIG}'`);
  const tsquery = usesAppSegmentation()
    ? buildCmsTokenQuery(tokens, siteId)
    : sql`plainto_tsquery(${cfg}::regconfig, ${keyword.trim()})`;
  return sql`${cmsContents.searchVector} @@ ${tsquery}`;
}

export function buildCmsTokenQuery(tokens: string[], siteId: number): SQL {
  const cfg = sql.raw(`'${TSVECTOR_CONFIG}'`);
  const synonyms = synonymsBySite.get(dictionaryKey(siteId));
  const groups = tokens.map((token) => {
    const alternatives = [token, ...(synonyms?.get(token) ?? [])].slice(0, 21);
    return sql`(${sql.join(
      alternatives.map((word) => sql`plainto_tsquery(${cfg}::regconfig, ${word})`),
      sql` || `,
    )})`;
  });
  return sql`(${sql.join(groups, sql` && `)})`;
}

export interface SearchVectorInput {
  siteId?: number;
  title: string;
  seoKeywords?: string | null;
  summary?: string | null;
  body?: string | null;
  /** 模型自定义字段中 searchable=true 的文本值 */
  extendTexts?: string[];
}

/**
 * 生成 search_vector 的 SQL 表达式：
 * 标题权重 A，关键词/摘要权重 B，正文与扩展字段权重 C。
 * simple 配置走应用层 jieba 分词；其他配置（如 zhparser 的 chinese_zh）由 PG 直接解析原文。
 * 仅限本文件与搜索服务内部使用；业务写入一律走 contentSearchVector / contentSearchVectorOnUpdate。
 */
export function buildSearchVector(input: SearchVectorInput): SQL {
  const cfg = sql.raw(`'${TSVECTOR_CONFIG}'`);
  if (usesAppSegmentation()) {
    const a = segmentForIndex(input.title, input.siteId);
    const b = segmentForIndex([input.seoKeywords ?? '', input.summary ?? ''].join(' '), input.siteId);
    const c = segmentForIndex([input.body ?? '', ...(input.extendTexts ?? [])].join(' '), input.siteId);
    return sql`setweight(to_tsvector(${cfg}::regconfig, ${a}), 'A') || setweight(to_tsvector(${cfg}::regconfig, ${b}), 'B') || setweight(to_tsvector(${cfg}::regconfig, ${c}), 'C')`;
  }
  const a = stripHtml(input.title);
  const b = stripHtml([input.seoKeywords ?? '', input.summary ?? ''].join(' '));
  const c = stripHtml([input.body ?? '', ...(input.extendTexts ?? [])].join(' ')).slice(0, 20000);
  return sql`setweight(to_tsvector(${cfg}::regconfig, ${a}), 'A') || setweight(to_tsvector(${cfg}::regconfig, ${b}), 'B') || setweight(to_tsvector(${cfg}::regconfig, ${c}), 'C')`;
}

/** 内容行中参与检索向量的字段（行、patch 或行片段均可满足该结构） */
export interface ContentSearchSource {
  title: string;
  seoKeywords?: string | null;
  summary?: string | null;
  body?: string | null;
}

/** 从模型扩展字段值中提取可检索的字符串（分发同步 / 种子等无模型上下文的场景） */
export function extendSearchTexts(extend: Record<string, unknown> | null | undefined): string[] {
  return Object.values(extend ?? {}).filter((value): value is string => typeof value === 'string');
}

/**
 * cms_contents.search_vector 的唯一写入口（新建 / 快照类写入）。
 * 所有 cmsContents 的 insert 必须经本函数派生检索向量；更新合并场景用
 * contentSearchVectorOnUpdate。禁止在业务代码中手工拼装 to_tsvector 表达式。
 */
export function contentSearchVector(siteId: number, source: ContentSearchSource, extendTexts: string[] = []): SQL {
  return buildSearchVector({
    siteId,
    title: source.title,
    seoKeywords: source.seoKeywords ?? null,
    summary: source.summary ?? null,
    body: source.body ?? null,
    extendTexts,
  });
}

/** 更新场景的唯一写入口：patch 未提供的可检索字段回落当前行的值 */
export function contentSearchVectorOnUpdate(
  current: ContentSearchSource & { siteId: number },
  patch: Partial<ContentSearchSource>,
  extendTexts: string[] = [],
): SQL {
  return contentSearchVector(
    current.siteId,
    {
      title: patch.title ?? current.title,
      seoKeywords: patch.seoKeywords !== undefined ? patch.seoKeywords : current.seoKeywords,
      summary: patch.summary !== undefined ? patch.summary : current.summary,
      body: patch.body !== undefined ? patch.body : current.body,
    },
    extendTexts,
  );
}

/** Node 侧高亮：将命中 token 用 <mark> 包裹（先 HTML 转义再高亮，防注入） */
export function highlightTokens(text: string, tokens: string[]): string {
  let out = escapeHtml(text);
  for (const t of tokens) {
    if (!t) continue;
    const escaped = escapeRegExp(escapeHtml(t));
    out = out.replace(new RegExp(escaped, 'gi'), (m) => `<mark>${m}</mark>`);
  }
  return out;
}

/** 从纯文本中截取包含首个命中词的摘要片段并高亮 */
export function buildSnippet(plainText: string, tokens: string[], radius = 60): string {
  if (!plainText) return '';
  const lower = plainText.toLowerCase();
  let hitIndex = -1;
  for (const t of tokens) {
    const i = lower.indexOf(t.toLowerCase());
    if (i >= 0 && (hitIndex < 0 || i < hitIndex)) hitIndex = i;
  }
  let fragment: string;
  if (hitIndex < 0) {
    fragment = plainText.slice(0, radius * 2);
  } else {
    const start = Math.max(0, hitIndex - radius);
    fragment =
      (start > 0 ? '…' : '') +
      plainText.slice(start, hitIndex + radius) +
      (hitIndex + radius < plainText.length ? '…' : '');
  }
  return highlightTokens(fragment, tokens);
}
