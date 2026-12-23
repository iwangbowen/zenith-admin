import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AppModal } from '@/components/AppModal';
import {
  Badge,
  Button,
  Dropdown,
  Empty,
  InputNumber,
  JsonViewer,
  Radio,
  RadioGroup,
  Space,
  Tag,
  TextArea,
  Toast,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import { RefreshCw, Trash2, MoreHorizontal, Pencil, Clock } from 'lucide-react';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { usePermission } from '@/hooks/usePermission';
import { useListSearch } from '@/hooks/useListSearch';
import { useUrlSelectionState } from '@/hooks/useUrlSelectionState';
import ConfigurableTable from '@/components/ConfigurableTable';
import PageLoading from '@/components/PageLoading';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { confirmAndDelete, deleteAction } from '@/components/list-page';
import { MasterDetailLayout } from '@/components/MasterDetailLayout';
import { NavListPanel, NavListItem } from '@/components/NavListPanel';
import type { CacheItem, CacheOverview } from '@zenith/shared/platform';
import { CACHE_CATEGORY_COLOR_BY_LABEL } from '@zenith/shared/platform';
import {
  cacheKeys,
  useBatchDeleteCacheKeys,
  useCacheValue,
  useCacheList,
  useCacheOverview,
  useClearAllCache,
  useDeleteCacheCategory,
  useDeleteCacheKey,
  useUpdateCacheTtl,
  useUpdateCacheValue,
} from '@/hooks/queries/cache';
import { BatchDeleteButton, ResetButton, SearchButton } from '@/components/toolbar-controls';
import { KeywordInput } from '@/components/search-filters';
import { formatUptime, formatSecondsHuman } from '@/utils/format';
import { StatCard, StatGrid } from '@/components/charts/StatCard';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import './CacheManagePage.css';

interface CategoryRow {
  category: string;
  segment: string;
  count: number;
}

interface SearchParams {
  keyword: string;
}

const defaultSearchParams: SearchParams = { keyword: '' };

const TYPE_COLORS: Record<string, 'blue' | 'green' | 'orange' | 'purple' | 'cyan'> = {
  string: 'blue',
  list: 'green',
  hash: 'orange',
  set: 'purple',
  zset: 'cyan',
};

/** 分类配色与后端分类表同源（@zenith/shared/platform），新增前缀只需登记一次 */
const CATEGORY_COLORS = CACHE_CATEGORY_COLOR_BY_LABEL;

function TtlBadge({ ttl }: Readonly<{ ttl: number }>) {
  if (ttl === -1)
    return (
      <Tag color="grey" size="small">
        永久
      </Tag>
    );
  if (ttl <= 0)
    return (
      <Tag color="red" size="small">
        已过期
      </Tag>
    );
  const hours = Math.floor(ttl / 3600);
  const minutes = Math.floor((ttl % 3600) / 60);
  const seconds = ttl % 60;
  let text: string;
  if (hours > 0) text = `${hours}小时${minutes}分`;
  else if (minutes > 0) text = `${minutes}分${seconds}秒`;
  else text = `${seconds}秒`;
  let color: 'orange' | 'yellow' | 'green';
  if (ttl < 300) color = 'orange';
  else if (ttl < 3600) color = 'yellow';
  else color = 'green';
  return (
    <Tag color={color} size="small">
      {text}
    </Tag>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

interface CategorySummary {
  /** 类型分布，多类型时为 `string 20 · hash 5` */
  types: string;
  /** 容量：string 累加字节数，集合类累加元素个数，单位不同分别展示 */
  capacity: string;
  /** 剩余 TTL 平均值（不含永久 / 已过期） */
  avgTtl: string;
  permanent: number;
  expiring: number;
  expired: number;
}

/** 汇总当前分类的键构成，供分类标题后的统计摘要使用 */
function summarizeCategory(items: readonly CacheItem[]): CategorySummary {
  const typeCounts = new Map<string, number>();
  let stringBytes = 0;
  let collectionItems = 0;
  let hasCollection = false;
  let permanent = 0;
  let expiring = 0;
  let expired = 0;
  let ttlSum = 0;
  let ttlCount = 0;
  for (const item of items) {
    typeCounts.set(item.type, (typeCounts.get(item.type) ?? 0) + 1);
    if (item.type === 'string') {
      stringBytes += item.size;
    } else {
      hasCollection = true;
      collectionItems += item.size;
    }
    if (item.ttl === -1) {
      permanent += 1;
    } else if (item.ttl <= 0) {
      expired += 1;
    } else {
      ttlSum += item.ttl;
      ttlCount += 1;
      if (item.ttl < 300) expiring += 1;
    }
  }

  const typeEntries = [...typeCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const types =
    typeEntries.length > 1
      ? typeEntries.map(([type, count]) => `${type} ${count}`).join(' · ')
      : (typeEntries[0]?.[0] ?? EMPTY_PLACEHOLDER);

  const capacityParts: string[] = [];
  if (typeCounts.has('string')) capacityParts.push(formatBytes(stringBytes));
  if (hasCollection) capacityParts.push(`${collectionItems.toLocaleString()} 项`);

  return {
    types,
    capacity: capacityParts.join(' + ') || formatBytes(0),
    avgTtl: ttlCount > 0 ? formatSecondsHuman(Math.round(ttlSum / ttlCount)) : EMPTY_PLACEHOLDER,
    permanent,
    expiring,
    expired,
  };
}

/** 分类统计的一个指标：单行「标签 + 数值」，与顶部全局统计同源但更紧凑 */
function CategoryStat({
  label,
  value,
  tone,
}: Readonly<{ label: string; value: ReactNode; tone?: 'warning' | 'danger' }>) {
  return (
    <span className="cache-category-stat">
      <span className="cache-category-stat__label">{label}</span>
      <span
        className="cache-category-stat__value"
        style={
          tone === 'warning'
            ? { color: 'var(--semi-color-warning)' }
            : tone === 'danger'
              ? { color: 'var(--semi-color-danger)' }
              : undefined
        }
      >
        {value}
      </span>
    </span>
  );
}

export default function CacheManagePage() {
  const queryClient = useQueryClient();
  const { hasPermission } = usePermission();
  const canEdit = hasPermission('system:cache:update');
  const canDelete = hasPermission('system:cache:delete');
  // 显式选中的分类以 `?category=` 同步到 URL（深链/刷新/页签直达）；选中对象按 key 派生
  const [selectedCategoryKey, setSelectedCategoryKey] = useUrlSelectionState('category');
  // 全量键列表 + 客户端过滤 / 客户端分页：submittedParams 进过滤谓词，「查询 / 重置」仍回源刷新
  const { pageSize, bindKeyword, submittedParams, handleSearch, handleReset } = useListSearch<SearchParams>({
    urlKey: 'list',
    defaults: defaultSearchParams,
    listKey: cacheKeys.lists,
  });
  const keyword = submittedParams.keyword;
  const [viewingItem, setViewingItem] = useState<CacheItem | null>(null);
  const [fullValue, setFullValue] = useState<string | null>(null);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [editMode, setEditMode] = useState(false);
  const [editValue, setEditValue] = useState('');
  const [ttlEditItem, setTtlEditItem] = useState<CacheItem | null>(null);
  const [ttlMode, setTtlMode] = useState<'persist' | 'custom'>('custom');
  const [ttlSeconds, setTtlSeconds] = useState<number>(3600);
  const listQuery = useCacheList();
  const overviewQuery = useCacheOverview();
  const valueQuery = useCacheValue(viewingItem?.key, !!viewingItem);
  const data = listQuery.data?.list ?? [];
  const overview: CacheOverview | null = overviewQuery.data ?? null;
  const loading = listQuery.isFetching;
  const overviewLoading = overviewQuery.isFetching;
  const deleteKeyMutation = useDeleteCacheKey();
  const batchDeleteMutation = useBatchDeleteCacheKeys();
  const deleteCategoryMutation = useDeleteCacheCategory();
  const clearAllMutation = useClearAllCache();
  const updateTtlMutation = useUpdateCacheTtl();
  const updateValueMutation = useUpdateCacheValue();
  const savingTtl = updateTtlMutation.isPending;
  const savingValue = updateValueMutation.isPending;

  const openValueModal = async (item: CacheItem) => {
    setViewingItem(item);
    setFullValue(null);
    setEditMode(false);
  };
  const fullValueLoading = valueQuery.isFetching;

  useEffect(() => {
    if (viewingItem) setFullValue(valueQuery.data ?? null);
  }, [viewingItem, valueQuery.data]);

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: cacheKeys.all });
  };

  useEffect(() => {
    setSelectedKeys([]);
  }, [listQuery.data]);

  // 按分类聚合
  const categoryRows: CategoryRow[] = (() => {
    const map = new Map<string, CategoryRow>();
    data.forEach((item) => {
      const existing = map.get(item.category);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(item.category, { category: item.category, segment: item.segment, count: 1 });
      }
    });
    return [...map.values()].sort((a, b) => a.category.localeCompare(b.category));
  })();

  // 默认选中第一个分类。单栏（窄屏）下 showDetail 由 selectedCategory 驱动，
  // 若沿用该默认会直接落到缓存条目详情，分类列表反而要点返回才能看到。
  // 布局形态参与选中派生，故用 state。
  const [isNarrowLayout, setIsNarrowLayout] = useState(false);

  // 选中派生：URL 深链值优先；无深链时桌面端回退首个分类（默认选中不入 URL），窄屏不自动选中
  const explicitCategory = selectedCategoryKey
    ? (categoryRows.find((r) => r.category === selectedCategoryKey) ?? null)
    : null;
  const selectedCategory = explicitCategory ?? (isNarrowLayout ? null : (categoryRows[0] ?? null));

  // 深链校验：数据就绪后分类不存在则清参，回退默认行为
  useEffect(() => {
    const list = listQuery.data?.list;
    if (!list) return;
    setSelectedCategoryKey((prev) => (prev && !list.some((item) => item.category === prev) ? null : prev));
  }, [listQuery.data, setSelectedCategoryKey]);

  // 右侧：当前选中分类的全部 key，关键词仅在分类内过滤
  const categoryItems = selectedCategory ? data.filter((item) => item.category === selectedCategory.category) : [];
  const displayedItems = keyword ? categoryItems.filter((item) => item.displayKey.includes(keyword)) : categoryItems;
  // 分类统计摘要：按分类全量计算，不受关键词过滤影响
  const categorySummary = summarizeCategory(categoryItems);

  // 切换分类时清空批量选择
  useEffect(() => {
    setSelectedKeys([]);
  }, [selectedCategory?.category]);

  const handleBatchDelete = () => {
    if (selectedKeys.length === 0) return;
    confirmAndDelete({
      title: `确定要删除选中的 ${selectedKeys.length} 个缓存键吗？`,
      content: '操作不可撤销，请谨慎。',
      run: () => batchDeleteMutation.mutateAsync({ body: { keys: selectedKeys } }),
      successMessage: (res) => `已删除 ${res.count ?? 0} 条缓存`,
    });
  };

  const handleDeleteCategory = (row: CategoryRow) => {
    confirmAndDelete({
      title: `确定要删除「${row.category}」分类下的所有缓存吗？`,
      content: `共 ${row.count} 条缓存将被删除，操作不可撤销。`,
      run: () => deleteCategoryMutation.mutateAsync({ body: { segment: row.segment } }),
      successMessage: (res) => `已删除 ${res.count ?? 0} 条缓存`,
      onDeleted: () => {
        if (selectedCategory?.category === row.category) {
          setSelectedCategoryKey(null);
        }
      },
    });
  };

  const handleClearAll = () => {
    confirmAndDelete({
      title: '确定要清空所有缓存吗？',
      content: '此操作将删除当前命名空间下的全部缓存，包括会话数据，操作不可撤销，请谨慎！',
      run: () => clearAllMutation.mutateAsync({}),
      successMessage: (res) => `已清空 ${res.count ?? 0} 条缓存`,
      onDeleted: () => setSelectedCategoryKey(null),
    });
  };

  const openTtlEdit = (item: CacheItem) => {
    setTtlEditItem(item);
    if (item.ttl === -1) {
      setTtlMode('persist');
      setTtlSeconds(3600);
    } else {
      setTtlMode('custom');
      setTtlSeconds(item.ttl > 0 ? item.ttl : 3600);
    }
  };

  const handleSaveTtl = async () => {
    if (!ttlEditItem) return;
    const ttl = ttlMode === 'persist' ? -1 : ttlSeconds;
    if (ttlMode === 'custom' && (!Number.isInteger(ttl) || ttl <= 0)) {
      Toast.warning('请输入大于 0 的秒数');
      return;
    }
    await updateTtlMutation.mutateAsync({ body: { key: ttlEditItem.key, ttl } });
    Toast.success('修改成功');
    setTtlEditItem(null);
  };

  const startEditValue = () => {
    setEditValue(fullValue ?? viewingItem?.value ?? '');
    setEditMode(true);
  };

  const handleSaveValue = async () => {
    if (!viewingItem) return;
    await updateValueMutation.mutateAsync({ body: { key: viewingItem.key, value: editValue } });
    Toast.success('修改成功');
    setFullValue(editValue);
    setEditMode(false);
  };

  const keyColumns: ColumnProps<CacheItem>[] = [
    {
      title: 'Key',
      dataIndex: 'displayKey',
      ellipsis: true,
      render: (v: string) => (
        <Tooltip content={v}>
          <code style={{ fontSize: 12 }}>{v}</code>
        </Tooltip>
      ),
    },
    {
      title: '类型',
      dataIndex: 'type',
      width: 80,
      render: (v: string) => (
        <Tag color={TYPE_COLORS[v] ?? 'grey'} size="small">
          {v}
        </Tag>
      ),
    },
    {
      title: '剩余 TTL',
      dataIndex: 'ttl',
      width: 110,
      render: (v: number) => <TtlBadge ttl={v} />,
    },
    {
      title: '大小',
      align: 'right',
      dataIndex: 'size',
      width: 90,
      render: (v: number, record: CacheItem) => {
        if (record.type === 'string') {
          return v > 1024 ? `${(v / 1024).toFixed(1)} KB` : `${v} B`;
        }
        return `${v} 项`;
      },
    },
    {
      title: '值预览',
      dataIndex: 'value',
      ellipsis: true,
      render: (v: string | null) =>
        v ? (
          <Tooltip content={v} style={{ maxWidth: 480 }}>
            <span style={{ fontFamily: 'monospace', fontSize: 12, color: 'var(--semi-color-text-2)' }}>{v}</span>
          </Tooltip>
        ) : (
          <span style={{ color: 'var(--semi-color-text-3)' }}>—</span>
        ),
    },
    createOperationColumn<CacheItem>({
      width: 210,
      actions: (record) => [
        {
          key: 'view',
          label: '查看',
          onClick: () => {
            void openValueModal(record);
          },
        },
        {
          key: 'ttl',
          label: 'TTL',
          hidden: !canEdit,
          onClick: () => openTtlEdit(record),
        },
        deleteAction({
          hidden: !canDelete,
          title: '确定要删除该缓存键吗？',
          content: (
            <span>
              Key：<code>{record.displayKey}</code>
            </span>
          ),
          run: () => deleteKeyMutation.mutateAsync({ body: { key: record.key } }),
        }),
      ],
    }),
  ];

  // Redis 概览放进右侧详情栏顶部，左侧分类栏因此可以占满整列高度；
  // 窄屏单栏模式下详情栏默认隐藏，此时概览跟随分类列表展示
  const overviewPanel = overview ? (
    <div
      className="cache-overview"
      style={{
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        padding: '10px 12px',
        borderBottom: '1px solid var(--semi-color-border)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <span
          style={{
            width: 8,
            height: 8,
            borderRadius: '50%',
            display: 'inline-block',
            background: overview.connected ? 'var(--semi-color-success)' : 'var(--semi-color-danger)',
          }}
        />
        <Typography.Text strong>Redis</Typography.Text>
        <Tag color={overview.connected ? 'green' : 'red'} size="small">
          {overview.connected ? '已连接' : '未连接'}
        </Tag>
        {overview.version && (
          <Typography.Text type="tertiary" size="small">
            v{overview.version}
          </Typography.Text>
        )}
        <Button
          style={{ marginLeft: 'auto' }}
          type="tertiary"
          theme="borderless"
          icon={<RefreshCw size={14} />}
          loading={overviewLoading}
          aria-label="刷新概览"
          title="刷新概览"
          disabled={overviewLoading}
          onClick={() => void overviewQuery.refetch()}
        />
      </div>

      <StatGrid minItemWidth={150} gap={12}>
        <StatCard title="命名空间 Key" value={String(data.length)} />
        <StatCard title="Redis 总 Key" value={String(overview.totalKeys)} />
        <StatCard title="内存占用" value={overview.usedMemoryHuman || `${overview.usedMemory} B`} />
        <StatCard
          title="命中率"
          value={`${overview.hitRate}%`}
          accent={
            overview.hitRate >= 90
              ? 'var(--semi-color-success)'
              : overview.hitRate < 70
                ? 'var(--semi-color-warning)'
                : undefined
          }
        />
        <StatCard title="客户端连接" value={String(overview.connectedClients)} />
        <StatCard title="运行时长" value={formatUptime(overview.uptimeSeconds)} />
        <StatCard
          title="内存碎片率"
          value={overview.memFragmentationRatio ? overview.memFragmentationRatio.toFixed(2) : EMPTY_PLACEHOLDER}
          accent={overview.memFragmentationRatio > 1.5 ? 'var(--semi-color-warning)' : undefined}
        />
      </StatGrid>
    </div>
  ) : overviewQuery.isLoading ? (
    <div style={{ flexShrink: 0 }}>
      <PageLoading inline />
    </div>
  ) : overviewQuery.isError ? (
    <Empty description="Redis 概览加载失败" style={{ flexShrink: 0, padding: 12 }} />
  ) : null;

  const cacheMaster = (
    <>
      {isNarrowLayout ? overviewPanel : null}
      <NavListPanel
        title="缓存分类"
        loading={loading}
        emptyText="暂无缓存分类"
        headerExtra={
          <Dropdown
            trigger="click"
            position="bottomRight"
            clickToHide
            render={
              <Dropdown.Menu>
                <Dropdown.Item onClick={refreshAll}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <RefreshCw size={14} /> 刷新
                  </span>
                </Dropdown.Item>
                {canDelete && (
                  <Dropdown.Item type="danger" onClick={handleClearAll}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Trash2 size={14} /> 清空全部
                    </span>
                  </Dropdown.Item>
                )}
              </Dropdown.Menu>
            }
          >
            <Button theme="borderless" size="small" icon={<MoreHorizontal size={14} />} />
          </Dropdown>
        }
        dataSource={categoryRows}
        renderItem={(row) => (
          <NavListItem
            key={row.category}
            active={selectedCategory?.category === row.category}
            onClick={() => setSelectedCategoryKey(row.category)}
            icon={
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  flexShrink: 0,
                  display: 'inline-block',
                  background: `var(--semi-color-${CATEGORY_COLORS[row.category] ?? 'grey'}-5, var(--semi-color-primary))`,
                }}
              />
            }
            primary={row.category}
            secondary={<Badge count={row.count} overflowCount={9999} type="primary" />}
            extraAlwaysVisible
            extra={
              canDelete ? (
                <Button
                  theme="borderless"
                  type="danger"
                  size="small"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDeleteCategory(row);
                  }}
                >
                  删除
                </Button>
              ) : undefined
            }
          />
        )}
      />
    </>
  );

  const cacheDetail = (
    <>
      {isNarrowLayout ? null : overviewPanel}
      <MasterDetailLayout.Header>
        {selectedCategory ? (
          <>
            <Tag
              color={CATEGORY_COLORS[selectedCategory.category] ?? 'grey'}
              size="small"
              style={{ whiteSpace: 'nowrap' }}
            >
              {selectedCategory.category}
            </Tag>
            <Badge count={displayedItems.length} overflowCount={9999} type="primary" />
            <div className="cache-category-stats">
              <CategoryStat label="类型" value={categorySummary.types} />
              <CategoryStat label="容量" value={categorySummary.capacity} />
              <CategoryStat label="平均 TTL" value={categorySummary.avgTtl} />
              {categorySummary.permanent > 0 && <CategoryStat label="永久" value={categorySummary.permanent} />}
              {categorySummary.expiring > 0 && (
                <CategoryStat label="即将过期" value={categorySummary.expiring} tone="warning" />
              )}
              {categorySummary.expired > 0 && (
                <CategoryStat label="已过期" value={categorySummary.expired} tone="danger" />
              )}
            </div>
          </>
        ) : (
          <span className="cache-detail-placeholder">请选择缓存分类</span>
        )}
      </MasterDetailLayout.Header>
      <MasterDetailLayout.Body>
        {selectedCategory ? (
          <>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <KeywordInput placeholder="搜索 Key 名称" {...bindKeyword('keyword')} width={260} />
              <SearchButton onClick={handleSearch} />
              <ResetButton onClick={handleReset} />
              {canDelete && selectedKeys.length > 0 && (
                <BatchDeleteButton count={selectedKeys.length} onClick={handleBatchDelete} />
              )}
            </div>
            <ConfigurableTable<CacheItem>
              clientPaginationKey="list"
              bordered
              size="small"
              columns={keyColumns}
              dataSource={displayedItems}
              loading={loading}
              onRefresh={refreshAll}
              refreshLoading={loading}
              rowKey="key"
              rowSelection={
                canDelete
                  ? {
                      selectedRowKeys: selectedKeys,
                      onChange: (keys?: (string | number)[]) => setSelectedKeys((keys ?? []).map(String)),
                    }
                  : undefined
              }
              pagination={{ pageSize }}
              empty="该分类暂无缓存数据"
            />
          </>
        ) : (
          <div
            style={{
              height: 200,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--semi-color-text-2)',
              fontSize: 14,
              border: '1px dashed var(--semi-color-border)',
              borderRadius: 'var(--semi-border-radius-small)',
            }}
          >
            请点击左侧分类查看对应的缓存键
          </div>
        )}
      </MasterDetailLayout.Body>
    </>
  );

  return (
    <div className="page-container page-container--stretch">
      <MasterDetailLayout
        master={cacheMaster}
        detail={cacheDetail}
        defaultSize={300}
        minSize={260}
        maxSize={420}
        persistKey="cache"
        showDetail={!!selectedCategory}
        onBack={() => setSelectedCategoryKey(null)}
        onResponsiveChange={setIsNarrowLayout}
        style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}
      />

      <AppModal
        title={
          <span>
            {editMode ? '编辑缓存值' : '查看缓存值'}
            {viewingItem && (
              <Typography.Text
                type="secondary"
                size="small"
                style={{ marginLeft: 8, fontWeight: 'normal', fontFamily: 'monospace' }}
              >
                {viewingItem.displayKey}
              </Typography.Text>
            )}
          </span>
        }
        visible={viewingItem != null}
        onCancel={() => {
          setViewingItem(null);
          setFullValue(null);
          setEditMode(false);
        }}
        footer={
          viewingItem && canEdit && viewingItem.type === 'string' ? (
            editMode ? (
              <Space>
                <Button onClick={() => setEditMode(false)}>取消</Button>
                <Button type="primary" theme="solid" loading={savingValue} onClick={() => void handleSaveValue()}>
                  保存
                </Button>
              </Space>
            ) : (
              <Button icon={<Pencil size={14} />} onClick={startEditValue} disabled={fullValueLoading}>
                编辑
              </Button>
            )
          ) : null
        }
        width={680}
      >
        {viewingItem && !editMode && (
          <JsonViewer
            key={viewingItem.key}
            value={(() => {
              const raw = fullValue ?? viewingItem.value;
              if (!raw) return '';
              try {
                return JSON.stringify(JSON.parse(raw), null, 2);
              } catch {
                return raw;
              }
            })()}
            height={360}
            width="100%"
            options={{ readOnly: true, autoWrap: true, formatOptions: { tabSize: 2, insertSpaces: true } }}
          />
        )}
        {viewingItem && editMode && (
          <TextArea
            value={editValue}
            onChange={setEditValue}
            autosize={{ minRows: 12, maxRows: 18 }}
            style={{ fontFamily: 'monospace', fontSize: 13 }}
            placeholder="请输入缓存值（字符串）"
          />
        )}
        {fullValueLoading && (
          <div style={{ textAlign: 'center', padding: '12px 0', color: 'var(--semi-color-text-2)', fontSize: 13 }}>
            加载完整内容中…
          </div>
        )}
      </AppModal>

      <AppModal
        title={
          <span>
            修改过期时间
            {ttlEditItem && (
              <Typography.Text
                type="secondary"
                size="small"
                style={{ marginLeft: 8, fontWeight: 'normal', fontFamily: 'monospace' }}
              >
                {ttlEditItem.displayKey}
              </Typography.Text>
            )}
          </span>
        }
        visible={ttlEditItem != null}
        onCancel={() => setTtlEditItem(null)}
        onOk={() => void handleSaveTtl()}
        okButtonProps={{ loading: savingTtl }}
        width={460}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, padding: '4px 0' }}>
          <RadioGroup value={ttlMode} onChange={(e) => setTtlMode(e.target.value as 'persist' | 'custom')}>
            <Radio value="custom">设置秒数</Radio>
            <Radio value="persist">永久（不过期）</Radio>
          </RadioGroup>
          {ttlMode === 'custom' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Clock size={14} style={{ color: 'var(--semi-color-text-2)' }} />
              <InputNumber
                min={1}
                step={60}
                value={ttlSeconds}
                onChange={(v) => setTtlSeconds(typeof v === 'number' ? v : Number(v) || 0)}
                style={{ width: 200 }}
                suffix="秒"
              />
              <Typography.Text type="tertiary" size="small">
                ≈ {formatUptime(ttlSeconds)}
              </Typography.Text>
            </div>
          )}
        </div>
      </AppModal>
    </div>
  );
}
