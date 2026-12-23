import PageLoading from '@/components/PageLoading';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useDebouncedValue } from '@tanstack/react-pacer';
import { Button, Empty, Input, List, Select, Space, Tag, Typography } from '@douyinfe/semi-ui';
import { Search, Bookmark } from 'lucide-react';
import {
  SEARCH_TYPE_ENTITY_TYPES,
  supportsEntityRelations,
  type CanonicalEntityRef,
  type GlobalSearchType,
} from '@zenith/shared/platform';
import EntityRelationButton, { EntityContextSheet } from '@/components/entity-relations/EntityRelationButton';
import { useGlobalSearch } from '@/hooks/queries/global-search';
import { renderLucideIcon } from '@/utils/icons';
import {
  GLOBAL_SEARCH_TYPE_LABELS,
  GLOBAL_SEARCH_TYPE_OPTIONS,
  isSafeInternalSearchRoute,
} from '@/utils/global-search';
import { trackEvent } from '@/utils/tracker';
import type { SearchHistoryEntry } from './search-history';
import { normalizeSearchHistoryEntry, pushSearchHistory, sanitizeSearchHistory } from './search-history';

const searchRoute = getRouteApi('/protected/admin-shell/search');
const TYPE_LABELS = GLOBAL_SEARCH_TYPE_LABELS;
const TYPE_OPTIONS = GLOBAL_SEARCH_TYPE_OPTIONS;
const SAVED_KEY = 'zenith:global-search:saved';
const RECENT_KEY = 'zenith:global-search:recent';
/** 输入停顿多久后才写入最近搜索，避免把 ad / adm / admi 等中间态逐条记录下来。 */
const RECENT_SETTLE_DELAY = 700;
type SavedSearch = SearchHistoryEntry;

function loadStored(key: string): SavedSearch[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown;
    if (!Array.isArray(value)) return [];
    return value.flatMap((item) => {
      const entry = normalizeSearchHistoryEntry(item);
      return entry ? [entry] : [];
    });
  } catch {
    return [];
  }
}

function persistStored(key: string, value: SavedSearch[]) {
  localStorage.setItem(key, JSON.stringify(value));
}

export default function GlobalSearchPage() {
  const router = useRouter();
  const navigate = searchRoute.useNavigate();
  const urlSearch = searchRoute.useSearch();
  const urlQuery = urlSearch.q ?? '';
  const urlType = urlSearch.type;
  const { entityType, entityKey } = urlSearch;
  const [entityRef, setEntityRef] = useState<CanonicalEntityRef | null>(null);

  useEffect(() => {
    if (!entityType || !entityKey) return;
    if (supportsEntityRelations(entityType)) setEntityRef({ type: entityType, key: entityKey });
    void navigate({
      search: (prev) => ({ ...prev, entityType: undefined, entityKey: undefined }),
      replace: true,
    }).catch(() => {});
  }, [entityType, entityKey, navigate]);

  const [draft, setDraft] = useState(urlQuery);
  const [type, setType] = useState<GlobalSearchType | undefined>(urlType);
  const [limit, setLimit] = useState(10);
  const [sort, setSort] = useState<'relevance' | 'type'>('relevance');
  const [saved, setSaved] = useState<SavedSearch[]>(() => loadStored(SAVED_KEY));
  const [recent, setRecent] = useState<SavedSearch[]>(() => sanitizeSearchHistory(loadStored(RECENT_KEY)));
  const search = useGlobalSearch(draft, true, type ? [type] : undefined, limit);
  const query = draft.trim();
  const [settledQuery] = useDebouncedValue(query, { wait: RECENT_SETTLE_DELAY });

  useEffect(() => {
    if (urlQuery === query && urlType === type) return;
    void navigate({
      search: (prev) => ({ ...prev, q: query || undefined, type }),
      replace: true,
    }).catch(() => {});
  }, [query, type, navigate, urlQuery, urlType]);

  // URL 变化时才反向同步；query/type 刻意不放入依赖，避免用户输入时被旧 URL 覆盖。
  useEffect(() => {
    if (urlQuery !== query) setDraft(urlQuery);
    if (urlType !== type) setType(urlType);
    // eslint-disable-next-line react/exhaustive-deps
  }, [urlQuery, urlType]);

  // recent 通过函数式更新写入，避免闭包持有旧快照导致同一条查询被重复记录。
  const recordRecent = useCallback((value: string, valueType?: GlobalSearchType) => {
    setRecent((prev) => pushSearchHistory(prev, { q: value, type: valueType }));
  }, []);

  // 仅当输入停顿且结果已返回时记入历史，不再把 ad / adm / admi 等中间态逐条写入。
  useEffect(() => {
    if (settledQuery !== query || query.length < 2 || !search.data) return;
    recordRecent(query, type);
  }, [query, settledQuery, type, search.data, recordRecent]);

  useEffect(() => {
    setLimit(10);
  }, [query, type]);

  // 历史变化即落盘：首次挂载也会写回一次，顺带清理旧版本遗留的重复项与输入中间态。
  useEffect(() => {
    persistStored(RECENT_KEY, recent);
  }, [recent]);

  const results = useMemo(() => {
    const list = [...(search.data?.results ?? [])];
    if (sort === 'type')
      list.sort(
        (a, b) =>
          TYPE_LABELS[a.type].localeCompare(TYPE_LABELS[b.type], 'zh-CN') || a.title.localeCompare(b.title, 'zh-CN'),
      );
    return list;
  }, [search.data?.results, sort]);

  function saveCurrent() {
    const entry = normalizeSearchHistoryEntry({ q: draft.trim(), type });
    if (!entry) return;
    const next = [entry, ...saved.filter((item) => item.q !== entry.q || item.type !== entry.type)].slice(0, 10);
    setSaved(next);
    persistStored(SAVED_KEY, next);
  }

  function removeSaved(item: SavedSearch) {
    const next = saved.filter((candidate) => candidate !== item);
    setSaved(next);
    persistStored(SAVED_KEY, next);
  }

  function removeRecent(item: SavedSearch) {
    setRecent((prev) => prev.filter((candidate) => candidate !== item));
  }

  function clearRecent() {
    setRecent([]);
  }

  return (
    <div className="page-container">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <Search size={20} />
        <Typography.Title heading={4} style={{ margin: 0 }}>
          搜索中心
        </Typography.Title>
      </div>

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <Input
          prefix={<Search size={16} />}
          value={draft}
          onChange={setDraft}
          onEnterPress={() => {
            const next = draft.trim();
            setDraft(next);
            if (next.length >= 2) recordRecent(next, type);
          }}
          placeholder="全局搜索"
          showClear
          style={{ width: 420 }}
        />
        <Select
          placeholder="全部类型"
          value={type}
          onChange={(value) => setType(value as GlobalSearchType | undefined)}
          optionList={TYPE_OPTIONS}
          showClear
          style={{ width: 160 }}
        />
        <Select
          value={sort}
          onChange={(value) => setSort(value as 'relevance' | 'type')}
          optionList={[
            { value: 'relevance', label: '按相关性' },
            { value: 'type', label: '按类型' },
          ]}
          style={{ width: 130 }}
        />
        <Button icon={<Bookmark size={14} />} onClick={saveCurrent} disabled={!query}>
          保存条件
        </Button>
      </div>

      {/* 标题与标签同排：Space 自身是 inline-flex，紧贴在文本节点后不留间距，故外层用 flex + gap 分隔 */}
      {recent.length > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <Typography.Text type="tertiary" size="small">
            最近搜索
          </Typography.Text>
          <Space wrap spacing={8}>
            {recent.map((item) => (
              <Tag
                key={`recent-${item.q}-${item.type ?? 'all'}`}
                closable
                onClose={() => removeRecent(item)}
                onClick={() => {
                  setDraft(item.q);
                  setType(item.type);
                }}
              >
                {item.label}
              </Tag>
            ))}
          </Space>
          <Button size="small" theme="borderless" type="tertiary" onClick={clearRecent}>
            清空
          </Button>
        </div>
      )}
      {saved.length > 0 && (
        <Space wrap spacing={8} style={{ marginBottom: 16 }}>
          {saved.map((item) => (
            <Tag
              key={`${item.q}-${item.type ?? 'all'}`}
              closable
              onClose={() => removeSaved(item)}
              onClick={() => {
                setDraft(item.q);
                setType(item.type);
              }}
            >
              {item.label}
            </Tag>
          ))}
        </Space>
      )}

      {search.isLoading && <PageLoading inline />}
      {!search.isFetching && search.error && <Empty description="搜索暂时不可用，请稍后重试" />}
      {!search.isFetching && !search.error && query.length >= 2 && results.length === 0 && (
        <Empty description="没有找到匹配结果" />
      )}
      {!search.isFetching && !search.error && query.length < 2 && <Empty description="输入至少 2 个字符开始搜索" />}

      {results.length > 0 && (
        <List
          size="default"
          split
          dataSource={results}
          renderItem={(item, index) => (
            <List.Item
              key={`${item.type}-${item.id}`}
              onClick={() => {
                if (!isSafeInternalSearchRoute(item.route)) return;
                recordRecent(query, type);
                trackEvent('global_search_result_click', { source: 'search-center', type: item.type });
                void router.navigate({ href: item.route }).catch(() => {});
              }}
              style={{ cursor: 'pointer', padding: '12px 8px' }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%', minWidth: 0 }}>
                <span
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 32,
                    height: 32,
                    borderRadius: 'var(--semi-border-radius-medium)',
                    background: 'var(--semi-color-fill-1)',
                    color: 'var(--semi-color-primary)',
                    flexShrink: 0,
                  }}
                >
                  {item.icon ? renderLucideIcon(item.icon, 16) : <Search size={16} />}
                </span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  {sort === 'type' && (index === 0 || results[index - 1]?.type !== item.type) && (
                    <div style={{ fontSize: 11, color: 'var(--semi-color-primary)', marginBottom: 3 }}>
                      {TYPE_LABELS[item.type]}
                    </div>
                  )}
                  <Typography.Text strong ellipsis>
                    {item.title}
                  </Typography.Text>
                  <div style={{ color: 'var(--semi-color-text-2)', fontSize: 12 }}>
                    {[TYPE_LABELS[item.type], item.subtitle, item.description].filter(Boolean).join(' · ')}
                  </div>
                  {item.highlights[0] && (
                    <div style={{ color: 'var(--semi-color-text-2)', fontSize: 12 }}>
                      命中：{item.highlights[0].text}
                    </div>
                  )}
                </span>
                {item.actions?.view !== false && (
                  <EntityRelationButton
                    entityRef={{ type: SEARCH_TYPE_ENTITY_TYPES[item.type], key: String(item.id) }}
                    onOpen={setEntityRef}
                  />
                )}
              </div>
            </List.Item>
          )}
        />
      )}

      {!search.isFetching && results.length >= limit && limit < 50 && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 16 }}>
          <Button onClick={() => setLimit((value) => Math.min(value + 10, 50))}>加载更多</Button>
        </div>
      )}
      {search.data?.partial && (
        <Typography.Text type="tertiary" style={{ display: 'block', marginTop: 12 }}>
          部分结果暂时不可用：{search.data.failedTypes.map((failedType) => TYPE_LABELS[failedType]).join('、')}
        </Typography.Text>
      )}
      {search.error && (
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 12 }}>
          <Button
            theme="borderless"
            onClick={() => {
              void search.refetch();
            }}
          >
            重新搜索
          </Button>
        </div>
      )}
      {entityRef && (
        <Suspense fallback={null}>
          <EntityContextSheet
            key={`${entityRef.type}:${entityRef.key}`}
            entityRef={entityRef}
            onClose={() => setEntityRef(null)}
          />
        </Suspense>
      )}
    </div>
  );
}
