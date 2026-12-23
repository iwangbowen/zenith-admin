import { useEffect, useMemo, useRef, useState } from 'react';
import { Table } from '@douyinfe/semi-ui';
import VChartCore from '@visactor/vchart';
import type { ISpec } from '@visactor/vchart';
import { VChart as VChartReact } from '@visactor/react-vchart';
import { aggregateReportRows, type ReportWidgetOptions } from '@zenith/shared/report';
import { chartOptions, type ChartPalette } from '@/components/charts';
import PageLoading from '@/components/PageLoading';
import { DataBar } from '@/components/data-viz/DataBar';
import { EmptyHint, fmtNumber, registeredMapNames, toNumber } from './widget-helpers';

/** 报表组件子视图：钻取面包屑、翻牌器、滚动榜单、地图、迷你趋势与透视表（原 WidgetRenderer.tsx 内嵌）。 */
/** 钻取面包屑：全部 > 值1 > 值2，点击回退到对应层级 */
export function DrillBreadcrumb({
  path,
  onJump,
}: {
  readonly path: { field: string; value: string }[];
  readonly onJump: (level: number) => void;
}) {
  return (
    <div className="report-drill-crumb">
      <button type="button" className="report-drill-crumb__item" onClick={() => onJump(0)}>
        全部
      </button>
      {path.map((p, i) => (
        <span key={`${p.field}-${p.value}`} className="report-drill-crumb__seg">
          <span className="report-drill-crumb__sep">/</span>
          {i === path.length - 1 ? (
            <span className="report-drill-crumb__current">{p.value}</span>
          ) : (
            <button type="button" className="report-drill-crumb__item" onClick={() => onJump(i + 1)}>
              {p.value}
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

// ─── 子组件 ──────────────────────────────────────────────────────────────────
function formatFlipperNumber(value: number, digits?: number, decimals?: number): string {
  const safeDecimals = Math.max(0, decimals ?? 0);
  const fixed = Math.abs(value).toFixed(safeDecimals);
  const [rawInteger, fraction] = fixed.split('.');
  const padded = digits && digits > 0 ? rawInteger.padStart(digits, '0') : rawInteger;
  const grouped = padded.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${value < 0 ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`;
}

function FlipperDigit({ digit }: { readonly digit: string }) {
  const value = Number(digit);
  const height = 44;
  return (
    <span
      style={{
        display: 'inline-block',
        width: 34,
        height,
        overflow: 'hidden',
        borderRadius: 'var(--semi-border-radius-medium)',
        background: 'linear-gradient(180deg, #142753 0%, #0e1b3a 100%)',
        // oxlint-disable-next-line eslint-js/no-restricted-syntax -- 数据大屏翻牌器：深色主题设计件，inset 高光 + 定制投影
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.18), 0 6px 18px rgba(0,0,0,0.18)',
        border: '1px solid rgba(90,216,255,0.22)',
        verticalAlign: 'middle',
      }}
    >
      <span
        style={{
          display: 'block',
          transform: `translateY(${-value * height}px)`,
          transition: 'transform 420ms cubic-bezier(0.2, 0.8, 0.2, 1)',
        }}
      >
        {'0123456789'.split('').map((n) => (
          <span
            key={n}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              height,
              color: '#5ad8ff',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
              fontSize: 30,
              fontWeight: 800,
              lineHeight: `${height}px`,
              textShadow: '0 0 12px rgba(90,216,255,0.45)',
            }}
          >
            {n}
          </span>
        ))}
      </span>
    </span>
  );
}

export function Flipper({
  value,
  digits,
  decimals,
  prefix,
  unit,
}: {
  readonly value: number;
  readonly digits?: number;
  readonly decimals?: number;
  readonly prefix?: string;
  readonly unit?: string;
}) {
  const chars = `${prefix ?? ''}${formatFlipperNumber(value, digits, decimals)}${unit ?? ''}`.split('');
  return (
    <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, flexWrap: 'wrap' }}>
        {chars.map((ch, i) =>
          /\d/.test(ch) ? (
            <FlipperDigit key={i} digit={ch} />
          ) : (
            <span
              key={i}
              style={{
                color: 'var(--semi-color-text-0)',
                fontSize: ch === ',' ? 24 : 26,
                fontWeight: 700,
                lineHeight: '44px',
                padding: ch.trim() ? '0 1px' : '0 4px',
              }}
            >
              {ch}
            </span>
          ),
        )}
      </div>
    </div>
  );
}

export function ScrollList({
  rows,
  cat,
  val,
  speed,
  showRank,
  onClick,
}: {
  readonly rows: Record<string, unknown>[];
  readonly cat: string;
  readonly val: string;
  readonly speed?: number;
  readonly showRank?: boolean;
  readonly onClick?: (v: string) => void;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const offsetRef = useRef(0);
  const listHeightRef = useRef(0);
  const [canScroll, setCanScroll] = useState(false);
  const [paused, setPaused] = useState(false);
  const max = Math.max(...rows.map((r) => toNumber(r[val])), 0) || 1;
  const scrollSpeed = Math.max(0, speed ?? 0);

  useEffect(() => {
    offsetRef.current = 0;
    if (trackRef.current) trackRef.current.style.transform = '';
    const update = () => {
      const viewport = viewportRef.current;
      const list = listRef.current;
      const nextHeight = list?.scrollHeight ?? 0;
      listHeightRef.current = nextHeight;
      const nextCanScroll = !!viewport && !!list && scrollSpeed > 0 && nextHeight > viewport.clientHeight + 1;
      setCanScroll(nextCanScroll);
      if (!nextCanScroll && trackRef.current) {
        offsetRef.current = 0;
        trackRef.current.style.transform = '';
      }
    };
    update();
    const ro = new ResizeObserver(update);
    if (viewportRef.current) ro.observe(viewportRef.current);
    if (listRef.current) ro.observe(listRef.current);
    return () => ro.disconnect();
  }, [rows, scrollSpeed]);

  // 直接写轨道 DOM 的 translate3d，避免 rAF 每帧 setState 重渲染整张榜单；高度取 ResizeObserver 缓存值
  useEffect(() => {
    if (!canScroll || scrollSpeed <= 0 || paused) return;
    let raf = 0;
    let last = 0;
    const tick = (ts: number) => {
      const listHeight = listHeightRef.current;
      const rowHeight = rows.length ? listHeight / rows.length : 32;
      if (last && listHeight > 0 && trackRef.current) {
        const delta = ((ts - last) / 1000) * scrollSpeed * rowHeight;
        offsetRef.current = (offsetRef.current + delta) % listHeight;
        trackRef.current.style.transform = `translate3d(0, ${-offsetRef.current}px, 0)`;
      }
      last = ts;
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [canScroll, paused, rows.length, scrollSpeed]);

  const renderRows = (duplicate = false) => (
    <div ref={duplicate ? undefined : listRef}>
      {rows.map((r, i) => {
        const name = String(r[cat] ?? '');
        const value = toNumber(r[val]);
        const pct = Math.max(0, Math.min(100, (value / max) * 100));
        const rankColor = i === 0 ? '#f7ba1e' : i === 1 ? '#c9cdd4' : i === 2 ? '#b87333' : 'var(--semi-color-fill-2)';
        return (
          <div
            key={`${duplicate ? 'd' : 'r'}-${i}-${name}`}
            onClick={onClick ? () => onClick(name) : undefined}
            style={{
              padding: '8px 4px',
              cursor: onClick ? 'pointer' : 'default',
              borderBottom: '1px solid var(--semi-color-border)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {showRank ? (
                <span
                  style={{
                    flex: '0 0 24px',
                    height: 22,
                    borderRadius: 'var(--semi-border-radius-large)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: i < 3 ? '#101828' : 'var(--semi-color-text-1)',
                    background: rankColor,
                    fontSize: 12,
                    fontWeight: 700,
                  }}
                >
                  {i + 1}
                </span>
              ) : null}
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  color: 'var(--semi-color-text-0)',
                  fontSize: 13,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {name}
              </span>
              <span style={{ color: 'var(--semi-color-text-1)', fontSize: 13, fontVariantNumeric: 'tabular-nums' }}>
                {fmtNumber(value)}
              </span>
            </div>
            <DataBar
              value={pct}
              max={100}
              color="linear-gradient(90deg, var(--semi-color-primary), #5ad8ff)"
              height={3}
              radius={999}
              style={{ marginTop: 6 }}
            />
          </div>
        );
      })}
    </div>
  );

  return (
    <div
      ref={viewportRef}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      style={{ height: '100%', overflowY: canScroll ? 'hidden' : 'auto', padding: '0 4px' }}
    >
      <div ref={trackRef} style={{ willChange: canScroll ? 'transform' : undefined }}>
        {renderRows()}
        {canScroll ? renderRows(true) : null}
      </div>
    </div>
  );
}

export function MapChart({
  geojsonUrl,
  mapName,
  areaField,
  valueField,
  rows,
  height,
  palette,
}: {
  readonly geojsonUrl: string;
  readonly mapName?: string;
  readonly areaField: string;
  readonly valueField: string;
  readonly rows: Record<string, unknown>[];
  readonly height: number;
  readonly palette: ChartPalette;
}) {
  const name = mapName?.trim() || geojsonUrl;
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(
    registeredMapNames.has(name) ? 'ready' : 'loading',
  );
  const [message, setMessage] = useState('');

  useEffect(() => {
    let alive = true;
    if (registeredMapNames.has(name)) {
      setStatus('ready');
      setMessage('');
      return;
    }
    setStatus('loading');
    setMessage('');
    fetch(geojsonUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<unknown>;
      })
      .then((geojson) => {
        VChartCore.registerMap(name, geojson);
        registeredMapNames.add(name);
        if (alive) setStatus('ready');
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setMessage(err instanceof Error ? err.message : String(err));
        setStatus('error');
      });
    return () => {
      alive = false;
    };
  }, [geojsonUrl, name]);

  const values = useMemo(
    () => rows.map((r) => ({ name: String(r[areaField] ?? ''), value: toNumber(r[valueField]) })),
    [areaField, rows, valueField],
  );
  const max = Math.max(...values.map((v) => v.value), 0) || 1;
  const spec = useMemo(
    () =>
      ({
        type: 'map',
        map: name,
        data: [{ id: 'd', values }],
        region: [{ roam: false }],
        color: {
          type: 'linear',
          field: 'value',
          domain: [0, max],
          range: [palette.dataColors[1] ?? '#9bdcff', palette.dataColors[0] ?? palette.primary],
          clamp: true,
        },
        series: [
          {
            type: 'map',
            map: name,
            nameField: 'name',
            valueField: 'value',
            dataKey: 'name',
            defaultFillColor: palette.fill1,
            area: {
              style: {
                fill: { field: 'value', scale: 'color' },
                stroke: palette.border,
                lineWidth: 1,
              },
            },
            label: {
              visible: true,
              style: { fill: palette.text1, fontSize: 10 },
            },
          },
        ],
        legends: { visible: true },
        tooltip: { visible: true },
      }) as ISpec & { map: string },
    [max, name, palette.border, palette.dataColors, palette.fill1, palette.primary, palette.text1, values],
  );

  if (status === 'loading') return <PageLoading inline />;
  if (status === 'error') return <EmptyHint text={`地图加载失败：${message}`} />;
  return <VChartReact spec={spec} options={chartOptions} style={{ width: '100%', height }} />;
}

export function Sparkline({ values }: { readonly values: number[] }) {
  const w = 120,
    h = 28;
  const max = Math.max(...values),
    min = Math.min(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - ((v - min) / span) * h}`).join(' ');
  return (
    <svg width={w} height={h} style={{ marginTop: 4 }}>
      <polyline points={pts} fill="none" stroke="var(--semi-color-primary)" strokeWidth={1.5} />
    </svg>
  );
}

export function PivotView({ rows, o }: { readonly rows: Record<string, unknown>[]; readonly o: ReportWidgetOptions }) {
  const rowDims = o.pivotRows ?? [];
  const colDim = o.pivotColumns?.[0];
  const valField = o.pivotValueField;
  const agg = o.pivotAggregate ?? 'sum';
  if (!rowDims.length || !valField) return <EmptyHint text="请配置行维度与值字段" />;

  const colValues = colDim ? Array.from(new Set(rows.map((r) => String(r[colDim] ?? '')))).sort() : ['值'];
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const r of rows) {
    const key = rowDims.map((d) => String(r[d] ?? '')).join(' / ');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  const aggOf = (rs: Record<string, unknown>[]) => aggregateReportRows(rs, valField, agg);
  const dataSource = Array.from(groups.entries()).map(([key, rs], i) => {
    const rec: Record<string, unknown> = { __rk: i, __row: key };
    if (colDim) for (const cv of colValues) rec[cv] = aggOf(rs.filter((r) => String(r[colDim] ?? '') === cv));
    else rec['值'] = aggOf(rs);
    return rec;
  });
  const columns = [
    { title: rowDims.join(' / '), dataIndex: '__row', fixed: 'left' as const, width: 160 },
    ...colValues.map((cv) => ({
      title: cv,
      dataIndex: cv,
      render: (v: unknown) => fmtNumber(toNumber(v), o.decimals),
    })),
  ];
  return (
    <div style={{ height: '100%', overflow: 'auto' }}>
      <Table
        size="small"
        bordered
        columns={columns}
        dataSource={dataSource}
        rowKey="__rk"
        pagination={false}
        scroll={{ x: Math.max(400, colValues.length * 120 + 160) }}
      />
    </div>
  );
}
