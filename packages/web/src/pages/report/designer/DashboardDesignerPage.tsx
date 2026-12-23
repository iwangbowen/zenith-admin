import { useState, useEffect, useCallback, useMemo, useRef, memo, type ComponentProps } from 'react';
import { useDebouncer } from '@tanstack/react-pacer';
import { HotkeysProvider, useAppHotkeys, useHotkey } from '@tanstack/react-hotkeys';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { Button, Input, Select, Toast, Typography, Empty, Tooltip, Form, Space, Modal } from '@douyinfe/semi-ui';
import PageLoading from '@/components/PageLoading';
import {
  Save,
  ArrowLeft,
  Eye,
  Trash2,
  Copy,
  Undo2,
  Redo2,
  SlidersHorizontal,
  LayoutGrid,
  Monitor,
  Settings2,
  Images,
} from 'lucide-react';
import GridLayout, { useContainerWidth, verticalCompactor, type Layout } from 'react-grid-layout';
import { Rnd } from 'react-rnd';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import '../report-grid.css';
import '../report-screen.css';
import { useHotkeyAria, useHotkeyLabel } from '@/hooks/useHotkeyLabel';
import { HotkeyKbd } from '@/components/hotkeys/HotkeyKbd';
import { usePermission } from '@/hooks/usePermission';
import { WidgetRenderer } from '../widgets/WidgetRenderer';
import { WIDGET_TYPES, type WidgetTypeMeta } from '../widgets/widget-meta';
import { useWidgetData } from '../widgets/useWidgetData';
import { FilterBar } from '../widgets/FilterBar';
import { ConfigPanel } from './ConfigPanel';
import { FilterConfigModal } from './FilterConfigModal';
import AppModal from '@/components/AppModal';
import { useReportDatasetDetail } from '@/hooks/queries/report-datasets';
import { useReportDashboardDetail } from '@/hooks/queries/report-dashboards';
import { useReportMetricLookup } from '@/hooks/queries/report-metrics';
import {
  useReportDesignerDashboardLookup,
  useReportDesignerDatasets,
  useSaveReportDashboardDesign,
} from '@/hooks/queries/report-designer';
import type {
  ReportWidget,
  ReportWidgetType,
  ReportGridItem,
  ReportCanvasItem,
  ReportWidgetOptions,
  ReportFilter,
  ReportDashboardConfig,
  ReportScreenConfig,
  ReportCarouselConfig,
  ReportDataResult,
} from '@zenith/shared/report';
const COLS = 12;
const ROW_HEIGHT = 40;
const DEFAULT_SCREEN: ReportScreenConfig = { width: 1920, height: 1080, scaleMode: 'fit', background: '#0a1330' };

/** 测量容器与 GridLayout 同步挂载，避免条件渲染 / 模式切换后 hook 拿不到 ref */
function MeasuredGridLayout(props: Omit<ComponentProps<typeof GridLayout>, 'width'>) {
  const { width, containerRef } = useContainerWidth();
  return (
    <div ref={containerRef}>
      <GridLayout {...props} width={width} />
    </div>
  );
}

interface Doc {
  layout: Layout;
  canvasLayout: ReportCanvasItem[];
  widgets: ReportWidget[];
  filters: ReportFilter[];
  config: ReportDashboardConfig;
}

function genId(): string {
  return `w_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}
function defaultOptions(type: ReportWidgetType): ReportWidgetOptions {
  return type === 'kpi' || type === 'gauge' ? { aggregate: 'sum' } : {};
}
function cleanLayout(l: Layout): ReportGridItem[] {
  return l.map((it) => ({
    i: it.i,
    x: it.x,
    y: it.y,
    w: it.w,
    h: it.h,
    ...(it.minW ? { minW: it.minW } : {}),
    ...(it.minH ? { minH: it.minH } : {}),
  }));
}
function defaultFilterValue(f: ReportFilter): unknown {
  if (f.defaultValue !== undefined) return f.defaultValue;
  return f.type === 'multiSelect' ? [] : undefined;
}
/** 首次进入大屏画布：用栅格布局换算像素坐标做初始摆放 */
function seedCanvasFromGrid(layout: Layout, screenWidth: number): ReportCanvasItem[] {
  const colW = screenWidth / COLS;
  return layout.map((it) => ({
    i: it.i,
    x: Math.round(it.x * colW),
    y: Math.round(it.y * (ROW_HEIGHT + 12)),
    w: Math.round(it.w * colW - 12),
    h: Math.round(it.h * (ROW_HEIGHT + 12) - 12),
    z: 1,
  }));
}
/** 栅格布局的下一空行（新增 / 复制组件的落点） */
function layoutNextY(layout: Layout): number {
  return layout.reduce((max, it) => Math.max(max, it.y + it.h), 0);
}

interface DesignerWidgetCardProps {
  readonly widget: ReportWidget;
  readonly data: ReportDataResult | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly filterValues: Record<string, unknown>;
  readonly canSave: boolean;
  readonly drag?: boolean;
  readonly onCopy: (i: string) => void;
  readonly onRemove: (i: string) => void;
}

/**
 * 设计器里的组件卡片。memo：选中、拖拽、撤销、筛选、自动保存等任何页面级状态变化都会让设计器整页重渲染，
 * 只有本卡片的 widget / 数据 / 筛选值变化时才重跑（回调由页面以稳定引用传入）。
 */
const DesignerWidgetCard = memo(function DesignerWidgetCard({
  widget,
  data,
  loading,
  error,
  filterValues,
  canSave,
  drag,
  onCopy,
  onRemove,
}: DesignerWidgetCardProps) {
  return (
    <div className="report-widget-card">
      <div className={`report-widget-card__header${drag ? ' report-widget-card__drag' : ''}`}>
        <span className="report-widget-card__title">{widget.title || '未命名组件'}</span>
        <div className="report-widget-card__actions">
          <Button
            theme="borderless"
            size="small"
            icon={<Copy size={13} />}
            disabled={!canSave}
            onClick={(e) => {
              e.stopPropagation();
              if (canSave) onCopy(widget.i);
            }}
            aria-label="复制"
          />
          <Button
            theme="borderless"
            size="small"
            type="danger"
            icon={<Trash2 size={13} />}
            disabled={!canSave}
            onClick={(e) => {
              e.stopPropagation();
              if (canSave) onRemove(widget.i);
            }}
            aria-label="删除"
          />
        </div>
      </div>
      <div className="report-widget-card__body">
        <WidgetRenderer widget={widget} data={data} loading={loading} error={error} filterValues={filterValues} />
      </div>
    </div>
  );
});

/** 仪表盘设计器保存快捷键（在 dashboard-designer 作用域内注册） */
function DashboardDesignerHotkeys({ onSave }: Readonly<{ onSave: () => void }>) {
  const appHotkeys = useAppHotkeys();
  useHotkey(appHotkeys['dashboardDesigner.save'], onSave);
  return null;
}

const dashboardDesignerRoute = getRouteApi('/protected/admin-shell/report/dashboards/$id/design');

export default function DashboardDesignerPage() {
  const { id } = dashboardDesignerRoute.useParams();
  const dashboardId = Number(id);
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const canSave = hasPermission('report:dashboard:update');
  const saveKey = useHotkeyLabel('dashboardDesigner.save');
  const saveAria = useHotkeyAria('dashboardDesigner.save');

  const [name, setName] = useState('');
  const [status, setStatus] = useState<'enabled' | 'disabled'>('enabled');
  const [remark, setRemark] = useState<string | null>(null);
  const [doc, setDoc] = useState<Doc>({ layout: [], canvasLayout: [], widgets: [], filters: [], config: {} });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filterValues, setFilterValues] = useState<Record<string, unknown>>({});
  const [filterModal, setFilterModal] = useState(false);
  const [screenModal, setScreenModal] = useState(false);
  const [carouselModal, setCarouselModal] = useState(false);
  const [designPage, setDesignPage] = useState(1);
  const [canvasScale, setCanvasScale] = useState(1);
  const [dirty, setDirty] = useState(false);
  const [revision, setRevision] = useState(1);
  const [conflictInfo, setConflictInfo] = useState<{ currentRevision: number } | null>(null);
  const canvasViewportRef = useRef<HTMLDivElement | null>(null);

  const docRef = useRef(doc);
  docRef.current = doc;
  const past = useRef<Doc[]>([]);
  const future = useRef<Doc[]>([]);
  const seededDashboardId = useRef<number | null>(null);

  const layoutMode = doc.config.layoutMode ?? 'grid';
  const screenConfig = useMemo(
    () => ({ ...DEFAULT_SCREEN, ...(doc.config.screenConfig ?? {}) }),
    [doc.config.screenConfig],
  );
  const isDark = doc.config.theme === 'dark';

  const carousel = doc.config.carousel;
  const carouselOn = !!carousel?.enabled && (carousel.pageCount ?? 1) > 1;
  const pageCount = Math.max(1, carousel?.pageCount ?? 1);
  // 编辑态：轮播开启时仅显示当前页的组件
  const pageWidgets = useMemo(
    () => (carouselOn ? doc.widgets.filter((w) => (w.page ?? 1) === designPage) : doc.widgets),
    [carouselOn, doc.widgets, designPage],
  );

  // 页数变化时夹紧当前编辑页
  useEffect(() => {
    setDesignPage((p) => Math.min(Math.max(1, p), pageCount));
  }, [pageCount]);

  const mutate = useCallback((updater: (d: Doc) => Doc, record = true) => {
    setDoc((cur) => {
      if (record) {
        past.current.push(cur);
        if (past.current.length > 60) past.current.shift();
        future.current = [];
      }
      setDirty(true);
      return updater(cur);
    });
  }, []);
  const snapshot = useCallback(() => {
    past.current.push(docRef.current);
    if (past.current.length > 60) past.current.shift();
    future.current = [];
  }, []);
  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(docRef.current);
    setDoc(prev);
  }, []);
  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(docRef.current);
    setDoc(next);
  }, []);

  const { get: getData, refresh: refreshWidgetData } = useWidgetData(doc.widgets, filterValues);
  const dashboardQuery = useReportDashboardDetail(dashboardId, !!dashboardId, 'draft');
  const datasetsQuery = useReportDesignerDatasets();
  const dashboardsQuery = useReportDesignerDashboardLookup(dashboardId);
  const metricsQuery = useReportMetricLookup({ status: 'published', limit: 100 }, hasPermission('report:metric:list'));
  const saveMutation = useSaveReportDashboardDesign();
  const datasets = datasetsQuery.data ?? [];
  const dashboards = dashboardsQuery.data ?? [];
  const metrics = metricsQuery.data ?? [];

  useEffect(() => {
    seededDashboardId.current = null;
  }, [dashboardId]);

  useEffect(() => {
    const dashboard = dashboardQuery.data;
    if (!dashboard || seededDashboardId.current === dashboard.id) return;
    seededDashboardId.current = dashboard.id;
    setName(dashboard.name);
    setStatus(dashboard.status);
    setRemark(dashboard.remark ?? null);
    setRevision(dashboard.revision);
    setDirty(false);
    setConflictInfo(null);
    setDoc({
      layout: (dashboard.layout ?? []) as Layout,
      canvasLayout: dashboard.canvasLayout ?? [],
      widgets: dashboard.widgets ?? [],
      filters: dashboard.filters ?? [],
      config: dashboard.config ?? {},
    });
    const fv: Record<string, unknown> = {};
    for (const f of dashboard.filters ?? []) fv[f.id] = defaultFilterValue(f);
    setFilterValues(fv);
  }, [dashboardQuery.data]);

  useEffect(() => {
    if (!dirty) return undefined;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  // Mod+S 保存快捷键由 DashboardDesignerHotkeys 在 dashboard-designer 作用域内注册

  // 画布缩放：等比适配可视区（宽高都装得下），保证进入时整屏居中可见
  useEffect(() => {
    if (layoutMode !== 'canvas') return;
    const el = canvasViewportRef.current;
    if (!el) return;
    const recompute = () => {
      const availW = el.clientWidth - 32;
      const availH = el.clientHeight - 32;
      const w = screenConfig.width || 1920;
      const h = screenConfig.height || 1080;
      const s = Math.min(1, availW / w, availH / h);
      setCanvasScale(s > 0 ? s : 1);
    };
    recompute();
    const ro = new ResizeObserver(recompute);
    ro.observe(el);
    return () => ro.disconnect();
  }, [layoutMode, screenConfig.width, screenConfig.height]);

  const nextY = useMemo(() => layoutNextY(doc.layout), [doc.layout]);

  const addWidget = useCallback(
    (meta: WidgetTypeMeta) => {
      const i = genId();
      const w: ReportWidget = {
        i,
        type: meta.type,
        title: meta.label,
        datasetId: null,
        options: defaultOptions(meta.type),
        ...(carouselOn ? { page: designPage } : {}),
      };
      const item: Layout[number] = {
        i,
        x: 0,
        y: nextY,
        w: meta.defaultSize.w,
        h: meta.defaultSize.h,
        minW: 2,
        minH: 2,
      };
      const colW = (screenConfig.width || 1920) / COLS;
      const cascade = (docRef.current.canvasLayout.length % 6) * 30;
      const cItem: ReportCanvasItem = {
        i,
        x: 40 + cascade,
        y: 40 + cascade,
        w: Math.round(meta.defaultSize.w * colW - 12),
        h: Math.round(meta.defaultSize.h * (ROW_HEIGHT + 12) - 12),
        z: 1,
      };
      mutate((d) => ({
        ...d,
        widgets: [...d.widgets, w],
        layout: [...d.layout, item],
        canvasLayout: [...d.canvasLayout, cItem],
      }));
      setSelectedId(i);
    },
    [nextY, mutate, screenConfig.width, carouselOn, designPage],
  );

  const removeWidget = useCallback(
    (i: string) => {
      // 删除组件立即生效且会被自动草稿保存，为防误删提供单步「撤销」
      const current = docRef.current;
      const removed = {
        widget: current.widgets.find((w) => w.i === i),
        layoutItem: current.layout.find((it) => it.i === i),
        canvasItem: current.canvasLayout.find((it) => it.i === i) ?? null,
      };
      mutate((d) => ({
        ...d,
        widgets: d.widgets.filter((w) => w.i !== i),
        layout: d.layout.filter((it) => it.i !== i),
        canvasLayout: d.canvasLayout.filter((it) => it.i !== i),
      }));
      setSelectedId((cur) => (cur === i ? null : cur));
      if (!removed.widget || !removed.layoutItem) return;
      const toastId = Toast.info({
        content: (
          <Space>
            <span>已删除「{removed.widget.title || '未命名组件'}」</span>
            <Button
              size="small"
              theme="borderless"
              onClick={() => {
                Toast.close(toastId);
                mutate((d) => ({
                  ...d,
                  widgets: [...d.widgets, removed.widget!],
                  layout: [...d.layout, removed.layoutItem!],
                  canvasLayout: removed.canvasItem ? [...d.canvasLayout, removed.canvasItem] : d.canvasLayout,
                }));
                setSelectedId(i);
              }}
            >
              撤销
            </Button>
          </Space>
        ),
        duration: 6,
      });
    },
    [mutate],
  );

  // 落点在 updater 内按当前布局计算：回调引用只依赖 mutate，卡片 memo 不会因每次拖拽改变布局而失效
  const copyWidget = useCallback(
    (i: string) => {
      const ni = genId();
      mutate((d) => {
        const w = d.widgets.find((x) => x.i === i);
        const it = d.layout.find((x) => x.i === i);
        const ci = d.canvasLayout.find((x) => x.i === i);
        if (!w || !it) return d;
        return {
          ...d,
          widgets: [...d.widgets, { ...w, i: ni, title: `${w.title} 副本` }],
          layout: [...d.layout, { ...it, i: ni, x: 0, y: layoutNextY(d.layout) }],
          canvasLayout: ci ? [...d.canvasLayout, { ...ci, i: ni, x: ci.x + 24, y: ci.y + 24 }] : d.canvasLayout,
        };
      });
      setSelectedId(ni);
    },
    [mutate],
  );

  const patchWidget = useCallback(
    (i: string, patch: Partial<ReportWidget>) => {
      mutate((d) => ({ ...d, widgets: d.widgets.map((w) => (w.i === i ? { ...w, ...patch } : w)) }));
    },
    [mutate],
  );
  const patchOptions = useCallback(
    (i: string, optPatch: Partial<ReportWidgetOptions>) => {
      mutate((d) => ({
        ...d,
        widgets: d.widgets.map((w) => (w.i === i ? { ...w, options: { ...w.options, ...optPatch } } : w)),
      }));
    },
    [mutate],
  );
  const patchCanvasItem = useCallback(
    (i: string, patch: Partial<ReportCanvasItem>) => {
      mutate(
        (d) => ({ ...d, canvasLayout: d.canvasLayout.map((it) => (it.i === i ? { ...it, ...patch } : it)) }),
        false,
      );
    },
    [mutate],
  );

  const onFiltersChange = useCallback(
    (filters: ReportFilter[]) => {
      mutate((d) => ({ ...d, filters }));
      setFilterValues((prev) => {
        const fv: Record<string, unknown> = {};
        for (const f of filters) fv[f.id] = f.id in prev ? prev[f.id] : defaultFilterValue(f);
        return fv;
      });
    },
    [mutate],
  );

  function switchMode(mode: 'grid' | 'canvas') {
    mutate((d) => {
      let canvasLayout = d.canvasLayout;
      if (mode === 'canvas' && canvasLayout.length === 0 && d.layout.length > 0) {
        canvasLayout = seedCanvasFromGrid(d.layout, d.config.screenConfig?.width || DEFAULT_SCREEN.width);
      }
      return { ...d, canvasLayout, config: { ...d.config, layoutMode: mode } };
    });
  }

  const buildPayload = useCallback(
    (expectedRevision = revision) => ({
      name,
      status,
      remark: remark || undefined,
      layout: cleanLayout(doc.layout),
      canvasLayout: doc.canvasLayout,
      widgets: doc.widgets,
      filters: doc.filters,
      config: doc.config,
      expectedRevision,
    }),
    [doc.canvasLayout, doc.config, doc.filters, doc.layout, doc.widgets, name, remark, revision, status],
  );

  const saveDraft = useCallback(
    async (expectedRevision = revision, silent = false) => {
      const res = await saveMutation.mutateAsync({ id: dashboardId, values: buildPayload(expectedRevision) });
      if (res.code === 0 && res.data) {
        setRevision(res.data.revision);
        setDirty(false);
        setConflictInfo(null);
        if (!silent) Toast.success('已保存');
        return true;
      }
      if (res.code === 409 && res.data) {
        const conflictData = res.data as unknown as { currentRevision: number };
        setConflictInfo({ currentRevision: conflictData.currentRevision });
        if (!silent) {
          Modal.warning({
            title: '草稿保存冲突',
            content: '当前草稿已被其他人更新。你可以先刷新查看最新版本，或在确认后基于最新 revision 再次覆盖保存。',
            okText: '知道了',
          });
        }
        return false;
      }
      throw new Error(res.message || '保存失败');
    },
    [buildPayload, dashboardId, revision, saveMutation],
  );

  const handleSave = useCallback(
    async (expectedRevision = revision, silent = false) => {
      await saveDraft(expectedRevision, silent);
    },
    [revision, saveDraft],
  );

  const autosaveDebouncer = useDebouncer(
    () => {
      void handleSave(revision, true).catch(() => undefined);
    },
    { wait: 1500 },
  );

  useEffect(() => {
    if (!canSave || !dirty || saveMutation.isPending) {
      autosaveDebouncer.cancel();
      return;
    }
    autosaveDebouncer.maybeExecute();
  }, [canSave, dirty, handleSave, revision, saveMutation.isPending, autosaveDebouncer]);

  function confirmNavigate(to: string) {
    if (dirty && !window.confirm('当前草稿尚未保存，确定离开吗？')) return;
    void navigate({ href: to });
  }

  function applyScreenConfig(patch: Partial<ReportScreenConfig>) {
    mutate((d) => ({
      ...d,
      config: { ...d.config, screenConfig: { ...DEFAULT_SCREEN, ...(d.config.screenConfig ?? {}), ...patch } },
    }));
  }

  function applyCarousel(patch: Partial<ReportCarouselConfig>) {
    mutate((d) => ({ ...d, config: { ...d.config, carousel: { ...d.config.carousel, ...patch } } }));
  }

  const selectedWidget = doc.widgets.find((w) => w.i === selectedId) ?? null;
  const selectedDatasetQuery = useReportDatasetDetail(
    selectedWidget?.datasetId ?? undefined,
    !!selectedWidget?.datasetId,
  );
  const selectedDataset = selectedDatasetQuery.data ?? null;
  const fieldOptions = useMemo(() => {
    if (!selectedWidget) return [];
    if (selectedDataset?.fields?.length)
      return selectedDataset.fields.map((f) => ({ value: f.name, label: f.label || f.name }));
    const cols = selectedWidget.datasetId ? (getData(selectedWidget).data?.columns ?? []) : [];
    return cols.map((c) => ({ value: c, label: c }));
  }, [selectedWidget, selectedDataset, getData]);

  if (
    (!!dashboardId && dashboardQuery.isPending) ||
    datasetsQuery.isPending ||
    dashboardsQuery.isPending ||
    metricsQuery.isPending
  )
    return <PageLoading inline />;

  const renderWidgetCard = (w: ReportWidget, opts?: { drag?: boolean }) => {
    const ds = getData(w);
    return (
      <DesignerWidgetCard
        widget={w}
        data={ds.data}
        loading={ds.loading}
        error={ds.error}
        filterValues={filterValues}
        canSave={canSave}
        drag={opts?.drag}
        onCopy={copyWidget}
        onRemove={removeWidget}
      />
    );
  };

  const pageTabs = carouselOn ? (
    <div className="report-page-tabs">
      {Array.from({ length: pageCount }, (_, i) => i + 1).map((p) => {
        const cnt = doc.widgets.filter((w) => (w.page ?? 1) === p).length;
        return (
          <button
            key={p}
            type="button"
            className={`report-page-tab${p === designPage ? ' is-active' : ''}`}
            onClick={() => setDesignPage(p)}
          >
            第{p}页{cnt ? ` · ${cnt}` : ''}
          </button>
        );
      })}
    </div>
  ) : null;

  return (
    <HotkeysProvider scope="dashboard-designer">
      <DashboardDesignerHotkeys
        onSave={() => {
          if (canSave) void handleSave();
        }}
      />
      <div className="report-designer">
        <div className="report-designer__topbar">
          <Button
            icon={<ArrowLeft size={16} />}
            theme="borderless"
            onClick={() => confirmNavigate('/report/dashboards')}
          >
            返回
          </Button>
          <Input
            value={name}
            onChange={(value) => {
              setName(value);
              setDirty(true);
            }}
            style={{ width: 200 }}
            placeholder="仪表盘名称"
          />
          <Select
            value={layoutMode}
            style={{ width: 132 }}
            onChange={(v) => switchMode(v as 'grid' | 'canvas')}
            optionList={[
              { value: 'grid', label: '栅格布局' },
              { value: 'canvas', label: '大屏画布' },
            ]}
            prefix={layoutMode === 'canvas' ? <Monitor size={14} /> : <LayoutGrid size={14} />}
          />
          <Tooltip content="撤销">
            <Button icon={<Undo2 size={16} />} theme="borderless" onClick={undo} />
          </Tooltip>
          <Tooltip content="重做">
            <Button icon={<Redo2 size={16} />} theme="borderless" onClick={redo} />
          </Tooltip>
          <Button icon={<SlidersHorizontal size={16} />} disabled={!canSave} onClick={() => setFilterModal(true)}>
            筛选器 {doc.filters.length ? `(${doc.filters.length})` : ''}
          </Button>
          <Button icon={<Images size={16} />} disabled={!canSave} onClick={() => setCarouselModal(true)}>
            轮播 {carouselOn ? `(${pageCount})` : ''}
          </Button>
          {layoutMode === 'canvas' ? (
            <Button icon={<Settings2 size={16} />} disabled={!canSave} onClick={() => setScreenModal(true)}>
              大屏设置
            </Button>
          ) : (
            <Select
              value={doc.config.theme ?? 'light'}
              style={{ width: 100 }}
              disabled={!canSave}
              onChange={(v) => mutate((d) => ({ ...d, config: { ...d.config, theme: v as 'light' | 'dark' } }))}
              optionList={[
                { value: 'light', label: '浅色' },
                { value: 'dark', label: '深色' },
              ]}
            />
          )}
          {dirty ? (
            <Typography.Text type="warning">草稿未保存</Typography.Text>
          ) : (
            <Tooltip content={`草稿修订版本 r${revision}，每次保存自动递增`}>
              <Typography.Text type="tertiary">已保存 · r{revision}</Typography.Text>
            </Tooltip>
          )}
          <div style={{ flex: 1 }} />
          <Button
            icon={<Eye size={16} />}
            onClick={() => confirmNavigate(`/report/dashboards/${dashboardId}/view?mode=draft`)}
          >
            预览
          </Button>
          <Button
            type="primary"
            icon={<Save size={16} />}
            loading={saveMutation.isPending}
            disabled={!canSave}
            onClick={() => void handleSave()}
            aria-keyshortcuts={saveAria}
            title={saveKey ? `保存 (${saveKey})` : '保存'}
          >
            保存
            <HotkeyKbd id="dashboardDesigner.save" mode="hint" />
          </Button>
        </div>

        <div className="report-designer__main">
          <div className="report-designer__palette">
            {['指标', '表格', '图表', '其它'].map((g) => (
              <div key={g}>
                <Typography.Text type="tertiary" size="small" style={{ display: 'block', margin: '8px 0 6px' }}>
                  {g}
                </Typography.Text>
                {WIDGET_TYPES.filter((m) => m.group === g).map((meta) => {
                  const Icon = meta.icon;
                  return (
                    <div
                      key={meta.type}
                      className={`report-palette-item${canSave ? '' : ' is-disabled'}`}
                      onClick={() => {
                        if (canSave) addWidget(meta);
                      }}
                      role="button"
                      tabIndex={0}
                    >
                      <Icon size={15} />
                      {meta.label}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>

          {layoutMode === 'canvas' ? (
            <div
              className="report-designer__canvas"
              style={{ padding: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
            >
              <FilterBar
                filters={doc.filters}
                values={filterValues}
                onChange={(fid, val) => setFilterValues((p) => ({ ...p, [fid]: val }))}
              />
              {pageTabs}
              <div className={`report-canvas-viewport${isDark ? ' report-screen--dark' : ''}`} ref={canvasViewportRef}>
                {pageWidgets.length === 0 ? (
                  <Empty
                    description={carouselOn ? '本页暂无组件，点击左侧组件添加到当前页' : '点击左侧组件添加到大屏画布'}
                    style={{ paddingTop: 60 }}
                  />
                ) : (
                  <div
                    className="report-canvas-design-frame"
                    style={{
                      width: Math.round(screenConfig.width * canvasScale),
                      height: Math.round(screenConfig.height * canvasScale),
                    }}
                  >
                    <div
                      className="report-canvas-design-stage report-screen-stage"
                      style={{
                        width: screenConfig.width,
                        height: screenConfig.height,
                        transform: `scale(${canvasScale})`,
                        background: screenConfig.backgroundImage
                          ? `center/cover no-repeat url(${screenConfig.backgroundImage})`
                          : isDark
                            ? undefined
                            : screenConfig.background,
                      }}
                    >
                      {pageWidgets.map((w) => {
                        const it = doc.canvasLayout.find((c) => c.i === w.i);
                        if (!it) return null;
                        const isSel = w.i === selectedId;
                        return (
                          <Rnd
                            key={w.i}
                            scale={canvasScale}
                            bounds="parent"
                            className={`report-canvas-rnd${isSel ? ' report-canvas-rnd--selected' : ''}`}
                            size={{ width: it.w, height: it.h }}
                            position={{ x: it.x, y: it.y }}
                            dragHandleClassName="report-widget-card__drag"
                            disableDragging={!canSave}
                            enableResizing={canSave}
                            onDragStart={snapshot}
                            onResizeStart={snapshot}
                            onMouseDownCapture={() => setSelectedId(w.i)}
                            onDragStop={(_e, d) => patchCanvasItem(w.i, { x: Math.round(d.x), y: Math.round(d.y) })}
                            onResizeStop={(_e, _dir, ref, _delta, pos) =>
                              patchCanvasItem(w.i, {
                                w: ref.offsetWidth,
                                h: ref.offsetHeight,
                                x: Math.round(pos.x),
                                y: Math.round(pos.y),
                              })
                            }
                            style={{ zIndex: isSel ? 999 : (it.z ?? 1) }}
                          >
                            {renderWidgetCard(w, { drag: true })}
                          </Rnd>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="report-designer__canvas" style={isDark ? { background: '#0b1020' } : undefined}>
              <FilterBar
                filters={doc.filters}
                values={filterValues}
                onChange={(fid, val) => setFilterValues((p) => ({ ...p, [fid]: val }))}
              />
              {pageTabs}
              {pageWidgets.length === 0 ? (
                <Empty
                  description={carouselOn ? '本页暂无组件，点击左侧组件添加到当前页' : '点击左侧组件添加到画布'}
                  style={{ paddingTop: 60 }}
                />
              ) : (
                <MeasuredGridLayout
                  className="report-grid"
                  layout={doc.layout}
                  gridConfig={{ cols: COLS, rowHeight: ROW_HEIGHT, margin: [12, 12] }}
                  dragConfig={{ enabled: canSave, handle: '.report-widget-card__drag' }}
                  resizeConfig={{ enabled: canSave }}
                  compactor={verticalCompactor}
                  onDragStart={snapshot}
                  onResizeStart={snapshot}
                  onLayoutChange={(l) =>
                    mutate((d) => {
                      const visible = new Set(l.map((x) => x.i));
                      const others = d.layout.filter((x) => !visible.has(x.i));
                      return { ...d, layout: [...others, ...l] };
                    }, false)
                  }
                >
                  {pageWidgets.map((w) => {
                    const isSel = w.i === selectedId;
                    return (
                      <div
                        key={w.i}
                        className={isSel ? 'report-widget--selected' : ''}
                        onMouseDownCapture={() => setSelectedId(w.i)}
                      >
                        {renderWidgetCard(w, { drag: true })}
                      </div>
                    );
                  })}
                </MeasuredGridLayout>
              )}
            </div>
          )}

          <div className="report-designer__config">
            {!selectedWidget ? (
              <Empty description="选择一个组件进行配置" style={{ paddingTop: 40 }} />
            ) : (
              <ConfigPanel
                key={selectedWidget.i}
                widget={selectedWidget}
                datasets={datasets}
                metrics={metrics}
                dashboards={dashboards}
                fieldOptions={fieldOptions}
                filters={doc.filters}
                datasetParams={selectedDataset?.params ?? []}
                pageCount={carouselOn ? pageCount : undefined}
                onPatch={(patch) => patchWidget(selectedWidget.i, patch)}
                onOptions={(patch) => patchOptions(selectedWidget.i, patch)}
                onPreview={refreshWidgetData}
              />
            )}
          </div>
        </div>

        <FilterConfigModal
          visible={filterModal}
          filters={doc.filters}
          datasets={datasets}
          onChange={onFiltersChange}
          onClose={() => setFilterModal(false)}
        />

        <AppModal
          title="多屏轮播设置"
          visible={carouselModal}
          onCancel={() => setCarouselModal(false)}
          onOk={() => setCarouselModal(false)}
          okText="完成"
          cancelText="关闭"
          width={440}
        >
          <Form
            key={carouselModal ? 'c-open' : 'c-closed'}
            labelPosition="left"
            labelWidth={96}
            initValues={{
              enabled: !!carousel?.enabled,
              pageCount: carousel?.pageCount ?? 2,
              intervalSec: carousel?.intervalSec ?? 10,
              showDots: carousel?.showDots !== false,
            }}
          >
            <Form.Switch field="enabled" label="启用轮播" onChange={(v) => applyCarousel({ enabled: !!v })} />
            <Form.InputNumber
              field="pageCount"
              label="总页数"
              min={1}
              max={20}
              step={1}
              onChange={(v) => applyCarousel({ pageCount: Math.max(1, Number(v) || 1) })}
              style={{ width: '100%' }}
              extraText="将组件分配到不同页，轮播时逐页展示"
            />
            <Form.InputNumber
              field="intervalSec"
              label="切换间隔"
              min={0}
              max={3600}
              step={1}
              onChange={(v) => applyCarousel({ intervalSec: Math.max(0, Number(v) || 0) })}
              suffix="秒"
              style={{ width: '100%' }}
              extraText="0 = 不自动切换（仅手动翻页）"
            />
            <Form.Switch field="showDots" label="显示页码点" onChange={(v) => applyCarousel({ showDots: !!v })} />
          </Form>
        </AppModal>

        <AppModal
          title="大屏设置"
          visible={screenModal}
          onCancel={() => setScreenModal(false)}
          onOk={() => setScreenModal(false)}
          okText="完成"
          cancelText="关闭"
          width={460}
        >
          <Form
            key={screenModal ? 'open' : 'closed'}
            labelPosition="left"
            labelWidth={96}
            initValues={{
              ...screenConfig,
              theme: doc.config.theme ?? 'dark',
              refreshInterval: doc.config.refreshInterval ?? 0,
            }}
          >
            <Space>
              <Form.InputNumber
                field="width"
                label="设计宽度"
                min={320}
                max={7680}
                step={10}
                onChange={(v) => applyScreenConfig({ width: Number(v) || DEFAULT_SCREEN.width })}
                suffix="px"
                style={{ width: 150 }}
              />
              <Form.InputNumber
                field="height"
                label="高度"
                min={240}
                max={4320}
                step={10}
                labelWidth={40}
                onChange={(v) => applyScreenConfig({ height: Number(v) || DEFAULT_SCREEN.height })}
                suffix="px"
                style={{ width: 130 }}
              />
            </Space>
            <Form.Select
              field="scaleMode"
              label="缩放方式"
              style={{ width: '100%' }}
              onChange={(v) => applyScreenConfig({ scaleMode: v as ReportScreenConfig['scaleMode'] })}
              optionList={[
                { value: 'fit', label: '等比铺满（letterbox）' },
                { value: 'width', label: '按宽度铺满' },
                { value: 'full', label: '拉伸铺满' },
              ]}
            />
            <Form.Select
              field="theme"
              label="主题"
              style={{ width: '100%' }}
              onChange={(v) => mutate((d) => ({ ...d, config: { ...d.config, theme: v as 'light' | 'dark' } }))}
              optionList={[
                { value: 'dark', label: '深色科技' },
                { value: 'light', label: '浅色' },
              ]}
            />
            <Form.Input
              field="background"
              label="背景色"
              onChange={(v) => applyScreenConfig({ background: v })}
              placeholder="#0a1330"
            />
            <Form.Input
              field="backgroundImage"
              label="背景图 URL"
              onChange={(v) => applyScreenConfig({ backgroundImage: v || undefined })}
              placeholder="选填，https://..."
              showClear
            />
            <Form.InputNumber
              field="refreshInterval"
              label="自动刷新"
              min={0}
              max={3600}
              step={5}
              onChange={(v) => mutate((d) => ({ ...d, config: { ...d.config, refreshInterval: Number(v) || 0 } }))}
              suffix="秒"
              style={{ width: '100%' }}
              extraText="0 = 不自动刷新"
            />
          </Form>
        </AppModal>
        <AppModal
          title="保存冲突"
          visible={!!conflictInfo}
          onCancel={() => setConflictInfo(null)}
          onOk={() => {
            if (conflictInfo) void handleSave(conflictInfo.currentRevision);
          }}
          okText="基于最新版本覆盖保存"
          cancelText="稍后处理"
        >
          <Typography.Paragraph>
            草稿已被其他人更新。请先刷新查看最新版本；如果确认继续覆盖，请点击“基于最新版本覆盖保存”进行二次提交。
          </Typography.Paragraph>
          <Button theme="borderless" onClick={() => window.location.reload()}>
            刷新当前页面
          </Button>
        </AppModal>
      </div>
    </HotkeysProvider>
  );
}
