import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import dayjs from 'dayjs';
import {
  Banner,
  Button,
  Descriptions,
  Skeleton,
  Tabs,
  TabPane,
  Toast,
  Typography,
  Select,
  Tag,
  Table,
  RadioGroup,
  Tooltip,
} from '@douyinfe/semi-ui';
import { LineChart, PieChart, chartOptions, makeLineSpec, makePieSpec, useChartPalette } from '@/components/charts';
import {
  RefreshCw,
  Cpu,
  HardDrive,
  Database,
  Server,
  MemoryStick,
  Layers,
  Activity,
  Network,
  Wifi,
  History,
  Thermometer,
  ListTree,
  Download,
  Copy as CopyIcon,
  ExternalLink,
  Bug,
} from 'lucide-react';
import DateTimeText from '@/components/DateTimeText';
import PageLoading from '@/components/PageLoading';
import { formatSecondsHuman } from '@/utils/format';
import { TABLE_PAGE_SIZE_OPTIONS, usePagination } from '@/hooks/usePagination';
import { useMonitorRefreshController } from './useMonitorRefreshController';
import {
  formatBitrate,
  formatNumber,
  formatTimestamp,
  getMeterTone,
  getProgressClass,
  HISTORY_RANGES,
  loadPrefs,
  MONITOR_PREFS_KEY,
  MONITOR_TABS,
  SKELETON_ROW_KEYS,
  type DbSlowQuery,
  type HistoryPoint,
  type HttpStats,
  type MonitorData,
  type MonitorPrefs,
  type MonitorTab,
  type RedisSlowEntry,
  type TimeseriesPoint,
  type TopProcesses,
  type TopProcessItem,
  type WsConnection,
  type WsDisconnect,
} from './monitor-helpers';
import { useExceptionOverview } from '@/hooks/queries/exception-logs';
import { usePermission } from '@/hooks/usePermission';
import { MetricMeter } from '@/components/data-viz/MetricMeter';
import './MonitorPage.css';
import { EMPTY_PLACEHOLDER, dateTimeColumn } from '@/utils/table-columns';
import { copyTextWithToast } from '@/utils/clipboard';
import ObservabilitySummaryPanel from './ObservabilitySummaryPanel';

import { useUrlTabState } from '@/hooks/useUrlTabState';
import { enumField, usePageSearchValue } from '@/lib/page-search';
import { enumValueOf, formatBytes } from '@zenith/shared/core';
import { MONITOR_HISTORY_RANGES, type MonitorHistoryRange } from '@zenith/shared/platform';
const { Text } = Typography;

export default function MonitorPage() {
  const palette = useChartPalette();
  const navigate = useNavigate();
  // 异常日志 24h 概览：只对持有查看权限的用户请求（多租户下租户管理员没有该接口）
  const { hasPermission } = usePermission();
  const exceptionOverviewQuery = useExceptionOverview(1, hasPermission('system:exception-log:list'));
  const exceptionOverview = exceptionOverviewQuery.data ?? null;
  const prefsRef = useRef(loadPrefs());
  // URL ?tab= 优先定位；无参数时回落到用户上次停留的 Tab（偏好记忆），偏好值非法时回总览
  const savedTab = prefsRef.current.activeTab as MonitorTab | undefined;
  const [activeTab, setActiveTab] = useUrlTabState(
    MONITOR_TABS,
    savedTab && MONITOR_TABS.includes(savedTab) ? savedTab : 'overview',
  );
  const defaultHistoryRange = enumValueOf(MONITOR_HISTORY_RANGES, prefsRef.current.historyRange) ?? '1h';
  const historyRangeField = useMemo(
    () => enumField(MONITOR_HISTORY_RANGES, defaultHistoryRange),
    [defaultHistoryRange],
  );
  const [historyRange, setHistoryRange] = usePageSearchValue('history.range', historyRangeField);
  /** 历史趋势统计口径：avg=桶内均值，max=桶内峰值（毛刺可见，用于容量规划） */
  const defaultHistoryStat = prefsRef.current.historyStat ?? 'avg';
  const historyStatField = useMemo(() => enumField(['avg', 'max'] as const, defaultHistoryStat), [defaultHistoryStat]);
  const [historyStat, setHistoryStat] = usePageSearchValue('history.stat', historyStatField);
  /** WS Tab 时长列 30s 自刷新 tick */
  const [, setDurationTick] = useState(0);
  /** GC 速率（基于两次快照 delta 估算） */
  const gcPrevRef = useRef<{ at: number; totalCount: number; totalDurationMs: number } | null>(null);
  const [gcRate, setGcRate] = useState<{ countPerMin: number; durationMsPerMin: number } | null>(null);
  const { buildPagination: buildConnectionsPagination } = usePagination({ pageSize: 10, urlKey: 'monitor' });
  const { buildPagination: buildDisconnectsPagination } = usePagination({ pageSize: 10, urlKey: 'monitor2' });
  const controller = useMonitorRefreshController({
    activeTab,
    historyRange,
    initialRefreshInterval: prefsRef.current.refreshInterval,
    initialHistoryRefreshInterval: prefsRef.current.historyRefreshInterval,
  });
  const {
    data,
    series,
    wsMetrics,
    history,
    historyInitialLoading,
    loading,
    realtimeInterval,
    historyInterval,
    refreshInterval,
    setRefreshInterval,
    refresh,
    refreshOptions,
    updatedAt,
    latestHistoryPeriod,
    isHistory,
    sseEnabled,
    sseStatus,
    errorMessage,
  } = controller;
  const refreshStatus = errorMessage
    ? 'error'
    : loading
      ? 'connecting'
      : refreshInterval === 0
        ? 'idle'
        : sseEnabled
          ? sseStatus
          : 'open';
  const refreshStatusText =
    errorMessage ??
    (loading
      ? '正在更新数据'
      : refreshInterval === 0
        ? '自动更新已暂停'
        : sseEnabled
          ? '实时连接正常'
          : '自动更新已开启');
  const connectionsPagination = buildConnectionsPagination(wsMetrics?.connections.length ?? 0);
  const disconnectsPagination = buildDisconnectsPagination(wsMetrics?.recentDisconnects.length ?? 0);

  // 实时指标与历史趋势分别记忆更新方式，切换 Tab 不改变另一类的暂停状态。
  useEffect(() => {
    const prefs: MonitorPrefs = {
      activeTab,
      refreshInterval: realtimeInterval,
      historyRefreshInterval: historyInterval,
      historyRange,
      historyStat,
    };
    try {
      localStorage.setItem(MONITOR_PREFS_KEY, JSON.stringify(prefs));
    } catch {
      /* 忽略配额错误 */
    }
  }, [activeTab, realtimeInterval, historyInterval, historyRange, historyStat]);

  // Windows 等平台无网络指标时，恢复的 activeTab 可能指向被隐藏的网络 Tab，回退总览
  useEffect(() => {
    if (activeTab === 'net' && data && (!data.network || data.network.length === 0)) {
      setActiveTab('overview');
    }
  }, [activeTab, data, setActiveTab]);

  // WS Tab 打开时每 30s tick 一次，让「已持续 / 最近活动」列自动更新
  useEffect(() => {
    if (activeTab !== 'ws') return;
    const t = setInterval(() => setDurationTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [activeTab]);

  // GC 速率估算：快照间 delta 换算为每分钟次数/耗时
  useEffect(() => {
    const gc = data?.node.gc;
    if (!gc) return;
    const prev = gcPrevRef.current;
    const now = Date.now();
    if (prev && now > prev.at) {
      const elapsedMin = (now - prev.at) / 60_000;
      const dCount = gc.totalCount - prev.totalCount;
      const dDur = gc.totalDurationMs - prev.totalDurationMs;
      // 进程重启（累计值回退）时丢弃本次 delta
      if (dCount >= 0 && elapsedMin > 0.05) {
        setGcRate({
          countPerMin: Math.round((dCount / elapsedMin) * 10) / 10,
          durationMsPerMin: Math.round((dDur / elapsedMin) * 100) / 100,
        });
      }
    }
    gcPrevRef.current = { at: now, totalCount: gc.totalCount, totalDurationMs: gc.totalDurationMs };
  }, [data]);

  const chartData = useMemo(() => series.map((p) => ({ ...p, time: formatTimestamp(p.t) })), [series]);

  const historyChartData = useMemo(
    () =>
      history.map((p) => ({
        ...p,
        time: p.t.length > 10 ? p.t.slice(5, 16) : p.t,
        // 旧数据无 Max 字段时回退均值，保证峰值视图不断线
        cpuMax: p.cpuMax ?? p.cpu,
        memoryMax: p.memoryMax ?? p.memory,
        diskMax: p.diskMax ?? p.disk,
        swapMax: p.swapMax ?? p.swap,
        load1Max: p.load1Max ?? p.load1,
        procCpuMax: p.procCpuMax ?? p.procCpu,
        heapMax: p.heapMax ?? p.heap,
        loopLagMax: p.loopLagMax ?? p.loopLag,
        qpsMax: p.qpsMax ?? p.qps,
        errorRateMax: p.errorRateMax ?? p.errorRate,
        netRxBpsMax: p.netRxBpsMax ?? p.netRxBps,
        netTxBpsMax: p.netTxBpsMax ?? p.netTxBps,
        diskReadBpsMax: p.diskReadBpsMax ?? p.diskReadBps,
        diskWriteBpsMax: p.diskWriteBpsMax ?? p.diskWriteBps,
      })),
    [history],
  );

  function renderSkeleton() {
    return (
      <Skeleton
        active
        loading
        placeholder={
          <div>
            <div style={{ display: 'flex', gap: 24, marginBottom: 24 }}>
              {['a', 'b', 'c', 'd', 'e', 'f'].map((k) => (
                <Skeleton.Button
                  key={k}
                  style={{ width: 64, height: 32, borderRadius: 'var(--semi-border-radius-small)' }}
                />
              ))}
            </div>
            <div className="monitor-overview-sys">
              {SKELETON_ROW_KEYS.map((k) => (
                <div key={k} style={{ padding: '10px 12px 10px 0', borderBottom: '1px solid var(--color-border)' }}>
                  <Skeleton.Title style={{ width: '40%', height: 12, margin: '0 0 8px' }} />
                  <Skeleton.Title style={{ width: '70%', height: 14, margin: 0 }} />
                </div>
              ))}
            </div>
          </div>
        }
      />
    );
  }

  function renderTrendChart(
    title: string,
    lines: { dataKey: keyof TimeseriesPoint; label: string; color: string }[],
    opts?: { unit?: string; bytes?: boolean; bitrate?: boolean },
  ) {
    const axis = opts?.bitrate
      ? { yLabel: (value: number) => formatBitrate(value) }
      : opts?.bytes
        ? { yLabel: (value: number) => formatBytes(value) }
        : opts?.unit
          ? { yLabel: (value: number) => `${value}${opts.unit}` }
          : undefined;
    const tooltip = opts?.bitrate
      ? { value: (value: number) => formatBitrate(Number(value)) }
      : opts?.bytes
        ? { value: (value: number) => formatBytes(Number(value)) }
        : undefined;
    const trendSpec = makeLineSpec({
      data: chartData,
      xField: 'time',
      series: lines.map((line) => ({ field: String(line.dataKey), name: line.label, color: line.color })),
      palette,
      ...(axis ? { axis } : {}),
      ...(tooltip ? { tooltip } : {}),
    });

    return (
      <div className="monitor-chart-card">
        <div className="monitor-chart-card__header">
          <span className="monitor-chart-card__title">
            <Activity size={14} />
            {title}
          </span>
          <Text type="tertiary" size="small">
            最近 1 小时（10 秒/点）
          </Text>
        </div>
        <div style={{ width: '100%', height: 220 }}>
          <LineChart {...trendSpec} options={chartOptions} height={220} />
        </div>
      </div>
    );
  }

  function renderHistoryChart(
    title: string,
    lines: { dataKey: keyof HistoryPoint; label: string; color: string }[],
    opts?: { unit?: string; bytes?: boolean },
  ) {
    const axis = opts?.bytes
      ? { yLabel: (value: number) => formatBytes(value) }
      : opts?.unit
        ? { yLabel: (value: number) => `${value}${opts.unit}` }
        : undefined;
    const tooltip = opts?.bytes ? { value: (value: number) => `${formatBytes(Number(value))}/s` } : undefined;
    // 峰值口径：dataKey 切换为对应的 xxxMax 字段（historyChartData 已做旧数据回退）
    const resolveField = (key: keyof HistoryPoint) => (historyStat === 'max' ? `${String(key)}Max` : String(key));
    const historySpec = makeLineSpec({
      data: historyChartData,
      xField: 'time',
      series: lines.map((line) => ({ field: resolveField(line.dataKey), name: line.label, color: line.color })),
      palette,
      ...(axis ? { axis } : {}),
      ...(tooltip ? { tooltip } : {}),
    });

    return (
      <div className="monitor-chart-card">
        <div className="monitor-chart-card__header">
          <span className="monitor-chart-card__title">
            <Activity size={14} />
            {title}
          </span>
        </div>
        <div style={{ width: '100%', height: 240 }}>
          <LineChart {...historySpec} options={chartOptions} height={240} />
        </div>
      </div>
    );
  }

  function exportHistoryCsv() {
    if (history.length === 0) {
      Toast.warning('暂无可导出的数据');
      return;
    }
    const cols: (keyof HistoryPoint)[] = [
      't',
      'cpu',
      'cpuMax',
      'memory',
      'memoryMax',
      'disk',
      'diskMax',
      'swap',
      'swapMax',
      'load1',
      'load1Max',
      'procCpu',
      'procCpuMax',
      'heap',
      'heapMax',
      'loopLag',
      'loopLagMax',
      'qps',
      'qpsMax',
      'errorRate',
      'errorRateMax',
      'netRxBps',
      'netRxBpsMax',
      'netTxBps',
      'netTxBpsMax',
      'diskReadBps',
      'diskReadBpsMax',
      'diskWriteBps',
      'diskWriteBpsMax',
    ];
    const lines = [
      cols.join(','),
      ...history.map((p) =>
        cols
          .map((c) => {
            const v = p[c];
            return v === undefined || v === null ? '' : String(v);
          })
          .join(','),
      ),
    ];
    // \uFEFF BOM 使 Excel 正确识别 UTF-8
    const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `monitor-history-${historyRange}-${dayjs().format('YYYYMMDD-HHmmss')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function renderHistoryTab() {
    return (
      <div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: 12,
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <Text type="tertiary" size="small">
            持久化历史趋势（每分钟采样落库），可用于容量规划与回溯分析
          </Text>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <RadioGroup
              type="button"
              buttonSize="small"
              value={historyStat}
              onChange={(e) => setHistoryStat(e.target.value as 'avg' | 'max')}
              options={[
                { label: '均值', value: 'avg' },
                { label: '峰值', value: 'max' },
              ]}
            />
            <Select
              value={historyRange}
              onChange={(v) => setHistoryRange(v as MonitorHistoryRange)}
              optionList={HISTORY_RANGES}
              style={{ width: 130 }}
              size="small"
            />
            <Button
              size="small"
              icon={<Download size={14} />}
              onClick={exportHistoryCsv}
              disabled={history.length === 0}
            >
              导出 CSV
            </Button>
          </div>
        </div>
        {historyInitialLoading ? (
          <PageLoading inline />
        ) : history.length === 0 ? (
          <div style={{ padding: '48px 0', textAlign: 'center' }}>
            <Text type="tertiary">
              {errorMessage ? '历史趋势加载失败，请点击顶部刷新重试' : '暂无历史数据（采样任务每分钟落库，请稍后再试）'}
            </Text>
          </div>
        ) : (
          <div className="monitor-history-grid">
            {renderHistoryChart(
              'CPU / 内存 / 磁盘 / Swap 使用率',
              [
                { dataKey: 'cpu', label: 'CPU', color: '#3b82f6' },
                { dataKey: 'memory', label: '内存', color: '#22c55e' },
                { dataKey: 'disk', label: '磁盘', color: '#f59e0b' },
                { dataKey: 'swap', label: 'Swap', color: '#a855f7' },
              ],
              { unit: '%' },
            )}
            {renderHistoryChart('系统负载 / 进程 CPU / 堆内存', [
              { dataKey: 'load1', label: '负载(1m)', color: '#ef4444' },
              { dataKey: 'procCpu', label: '进程CPU%', color: '#06b6d4' },
              { dataKey: 'heap', label: '堆内存%', color: '#8b5cf6' },
            ])}
            {renderHistoryChart(
              '网络吞吐',
              [
                { dataKey: 'netRxBps', label: '下行', color: '#3b82f6' },
                { dataKey: 'netTxBps', label: '上行', color: '#f97316' },
              ],
              { bytes: true },
            )}
            {renderHistoryChart(
              '磁盘 IO',
              [
                { dataKey: 'diskReadBps', label: '读取', color: '#22c55e' },
                { dataKey: 'diskWriteBps', label: '写入', color: '#ef4444' },
              ],
              { bytes: true },
            )}
            {renderHistoryChart('请求 QPS / 错误率', [
              { dataKey: 'qps', label: 'QPS', color: '#3b82f6' },
              { dataKey: 'errorRate', label: '错误率%', color: '#ef4444' },
            ])}
            {renderHistoryChart('事件循环延迟', [{ dataKey: 'loopLag', label: '延迟(ms)', color: '#a855f7' }], {
              unit: 'ms',
            })}
          </div>
        )}
      </div>
    );
  }

  function renderTopProcesses(tp?: TopProcesses | null) {
    if (!tp) return <Text type="tertiary">暂无进程数据</Text>;
    const cpuCols = [
      {
        title: '进程',
        dataIndex: 'name',
        render: (v: string, r: TopProcessItem) => (
          <span>
            <Text strong>{v}</Text>{' '}
            <Text type="tertiary" size="small">
              #{r.pid}
            </Text>
          </span>
        ),
      },
      { title: 'CPU%', dataIndex: 'cpu', width: 90, align: 'right' as const, render: (v: number) => `${v}%` },
    ];
    const memCols = [
      {
        title: '进程',
        dataIndex: 'name',
        render: (v: string, r: TopProcessItem) => (
          <span>
            <Text strong>{v}</Text>{' '}
            <Text type="tertiary" size="small">
              #{r.pid}
            </Text>
          </span>
        ),
      },
      {
        title: '内存',
        dataIndex: 'memBytes',
        width: 130,
        align: 'right' as const,
        render: (v: number, r: TopProcessItem) => `${formatBytes(v)} (${r.memPercent}%)`,
      },
    ];
    return (
      <div className="monitor-topproc-grid">
        <div>
          <Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 6 }}>
            CPU 占用 Top 5
          </Text>
          <Table size="small" pagination={false} dataSource={tp.byCpu} columns={cpuCols} rowKey="pid" />
        </div>
        <div>
          <Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 6 }}>
            内存占用 Top 5
          </Text>
          <Table size="small" pagination={false} dataSource={tp.byMemory} columns={memCols} rowKey="pid" />
        </div>
      </div>
    );
  }

  function renderHttpTab(http?: HttpStats) {
    if (!http) return <Text type="tertiary">暂无 HTTP 统计</Text>;
    return (
      <>
        <Descriptions
          data={[
            { key: '瞬时 QPS（最近 1s）', value: formatNumber(http.currentQps) },
            { key: '平均 QPS（最近 60s）', value: http.qps.toFixed(2) },
            { key: '60s 内总请求', value: formatNumber(http.total) },
            { key: '60s 内错误数', value: formatNumber(http.errors) },
            { key: '错误率', value: `${http.errorRate}%` },
            { key: '累计 4xx / 5xx', value: `${formatNumber(http.total4xx)} / ${formatNumber(http.total5xx)}` },
            { key: 'P50 延迟', value: `${http.p50} ms` },
            { key: 'P95 延迟', value: `${http.p95} ms` },
            { key: 'P99 延迟', value: `${http.p99} ms` },
            { key: '峰值延迟', value: `${http.max} ms` },
          ]}
          column={2}
          layout="horizontal"
          align="left"
        />
        {renderTrendChart('QPS / 错误率', [
          { dataKey: 'qps', label: 'QPS', color: '#1677ff' },
          { dataKey: 'errorRate', label: '错误率(%)', color: '#ff4d4f' },
        ])}
      </>
    );
  }

  /** 长文本单元格：截断 + Tooltip 全文 + 复制按钮 */
  function renderCopyableCell(text: string) {
    return (
      <div className="monitor-copyable-cell">
        <Tooltip content={<span style={{ wordBreak: 'break-all' }}>{text}</span>} position="top">
          <span className="monitor-copyable-cell__text">{text}</span>
        </Tooltip>
        <Button
          size="small"
          theme="borderless"
          type="tertiary"
          icon={<CopyIcon size={12} />}
          aria-label="复制"
          onClick={() => {
            void copyTextWithToast(text);
          }}
        />
      </div>
    );
  }

  function renderSlowQueries(qs?: DbSlowQuery[] | null, available?: boolean) {
    if (!available || !qs) {
      return (
        <Text type="tertiary" size="small">
          慢查询统计需启用 PostgreSQL <code>pg_stat_statements</code> 扩展
        </Text>
      );
    }
    if (qs.length === 0)
      return (
        <Text type="tertiary" size="small">
          暂无慢查询样本
        </Text>
      );
    return (
      <table className="monitor-slow-table">
        <thead>
          <tr>
            <th>SQL</th>
            <th>调用次数</th>
            <th>平均耗时</th>
            <th>累计耗时</th>
          </tr>
        </thead>
        <tbody>
          {qs.map((q, i) => (
            <tr key={`${q.query.slice(0, 32)}-${i}`}>
              <td className="monitor-slow-query">{renderCopyableCell(q.query)}</td>
              <td>{formatNumber(q.calls)}</td>
              <td>{q.meanMs.toFixed(2)} ms</td>
              <td>{q.totalMs.toFixed(2)} ms</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  function renderRedisSlowLog(items?: RedisSlowEntry[]) {
    if (!items || items.length === 0)
      return (
        <Text type="tertiary" size="small">
          暂无慢日志
        </Text>
      );
    return (
      <table className="monitor-slow-table">
        <thead>
          <tr>
            <th>时间</th>
            <th>耗时</th>
            <th>命令</th>
          </tr>
        </thead>
        <tbody>
          {items.map((e) => (
            <tr key={e.id}>
              <td>
                <DateTimeText value={e.timestamp * 1000} mode="absolute" />
              </td>
              <td>{e.durationMs.toFixed(2)} ms</td>
              <td className="monitor-slow-query">{renderCopyableCell(e.command)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  function renderDiskTab(d: MonitorData) {
    const io = d.diskIo ? (
      <div className="monitor-diskio-row">
        <div className="monitor-diskio-item">
          <Text type="tertiary" size="small">
            磁盘读取
          </Text>
          <Text strong>{formatBytes(d.diskIo.readBps)}/s</Text>
        </div>
        <div className="monitor-diskio-item">
          <Text type="tertiary" size="small">
            磁盘写入
          </Text>
          <Text strong>{formatBytes(d.diskIo.writeBps)}/s</Text>
        </div>
      </div>
    ) : null;
    const ioTrend =
      chartData.length > 1 && d.diskIo
        ? renderTrendChart(
            '磁盘 IO 趋势',
            [
              { dataKey: 'diskReadBps', label: '读取', color: '#22c55e' },
              { dataKey: 'diskWriteBps', label: '写入', color: '#ef4444' },
            ],
            { bytes: true },
          )
        : null;
    if (d.disks && d.disks.length > 0) {
      return (
        <>
          {io}
          <table className="monitor-slow-table monitor-disk-table">
            <thead>
              <tr>
                <th>文件系统</th>
                <th>挂载点</th>
                <th>总容量</th>
                <th>已用</th>
                <th>可用</th>
                <th>使用率</th>
              </tr>
            </thead>
            <tbody>
              {d.disks.map((it) => (
                <tr key={`${it.filesystem}-${it.mount}`}>
                  <td className="monitor-disk-fs">{it.filesystem}</td>
                  <td>{it.mount}</td>
                  <td>{formatBytes(it.total)}</td>
                  <td>{formatBytes(it.used)}</td>
                  <td>{formatBytes(it.free)}</td>
                  <td style={{ minWidth: 140 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <MetricMeter
                        value={it.usagePercent}
                        label={`${it.mount} 磁盘使用率`}
                        valueText={`${it.usagePercent}%`}
                        tone={getMeterTone(it.usagePercent)}
                        style={{ flex: 1 }}
                      />
                      <Text size="small">{it.usagePercent}%</Text>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {ioTrend}
        </>
      );
    }
    if (d.disk) {
      return (
        <>
          {io}
          <Descriptions
            data={[
              { key: '挂载点', value: d.disk.mount ?? '/' },
              { key: '总容量', value: formatBytes(d.disk.total) },
              { key: '已使用', value: formatBytes(d.disk.used) },
              { key: '可用空间', value: formatBytes(d.disk.free) },
              { key: '使用率', value: `${d.disk.usagePercent}%` },
            ]}
            column={2}
            layout="horizontal"
            align="left"
          />
          {ioTrend}
        </>
      );
    }
    return <Text type="tertiary">磁盘信息不可用</Text>;
  }

  function renderRealtimePlaceholder() {
    if (loading) return renderSkeleton();
    return (
      <div className="monitor-loading">
        <Text type="tertiary">{errorMessage ? '监控数据加载失败，请点击顶部刷新重试' : '暂无监控数据'}</Text>
      </div>
    );
  }

  function renderContent() {
    const heapPercent =
      data && data.node.memoryUsage.heapTotal > 0
        ? Math.round((data.node.memoryUsage.heapUsed / data.node.memoryUsage.heapTotal) * 100)
        : 0;

    return (
      <Tabs collapsible="auto" type="line" activeKey={activeTab} onChange={(k) => setActiveTab(k as MonitorTab)}>
        {/* ===== 总览 ===== */}
        <TabPane
          tab={
            <span className="monitor-tab-label">
              <Server size={14} />
              总览
            </span>
          }
          itemKey="overview"
        >
          {data ? (
            <>
              <div className="monitor-overview-grid">
                <div className="monitor-overview-metric">
                  <div className="monitor-overview-metric__header">
                    <Cpu size={15} />
                    <Text strong>CPU</Text>
                  </div>
                  <div className={`monitor-overview-metric__value ${getProgressClass(data.cpu.usage)}`}>
                    {data.cpu.usage}%
                  </div>
                  <MetricMeter
                    value={data.cpu.usage}
                    label="CPU 使用率"
                    valueText={`${data.cpu.usage}%`}
                    tone={getMeterTone(data.cpu.usage)}
                  />
                  <div className="monitor-overview-metric__info">
                    <Text type="tertiary" size="small">
                      {data.cpu.cores} 核 · {data.cpu.speed} MHz
                    </Text>
                    <Text type="tertiary" size="small">
                      负载 {data.cpu.loadAvg.map((v) => v.toFixed(2)).join(' / ')}
                    </Text>
                  </div>
                </div>
                <div className="monitor-overview-metric">
                  <div className="monitor-overview-metric__header">
                    <MemoryStick size={15} />
                    <Text strong>内存</Text>
                  </div>
                  <div className={`monitor-overview-metric__value ${getProgressClass(data.memory.usagePercent)}`}>
                    {data.memory.usagePercent}%
                  </div>
                  <MetricMeter
                    value={data.memory.usagePercent}
                    label="内存使用率"
                    valueText={`${data.memory.usagePercent}%`}
                    tone={getMeterTone(data.memory.usagePercent)}
                  />
                  <div className="monitor-overview-metric__info">
                    <Text type="tertiary" size="small">
                      已用 {formatBytes(data.memory.used)}
                    </Text>
                    <Text type="tertiary" size="small">
                      共 {formatBytes(data.memory.total)}
                    </Text>
                  </div>
                </div>
                <div className="monitor-overview-metric">
                  <div className="monitor-overview-metric__header">
                    <HardDrive size={15} />
                    <Text strong>磁盘</Text>
                  </div>
                  {data.disk ? (
                    <>
                      <div className={`monitor-overview-metric__value ${getProgressClass(data.disk.usagePercent)}`}>
                        {data.disk.usagePercent}%
                      </div>
                      <MetricMeter
                        value={data.disk.usagePercent}
                        label="磁盘使用率"
                        valueText={`${data.disk.usagePercent}%`}
                        tone={getMeterTone(data.disk.usagePercent)}
                      />
                      <div className="monitor-overview-metric__info">
                        <Text type="tertiary" size="small">
                          已用 {formatBytes(data.disk.used)}
                        </Text>
                        <Text type="tertiary" size="small">
                          共 {formatBytes(data.disk.total)}
                        </Text>
                      </div>
                    </>
                  ) : (
                    <Text type="tertiary" size="small">
                      不可用
                    </Text>
                  )}
                </div>
                <div className="monitor-overview-metric">
                  <div className="monitor-overview-metric__header">
                    <Server size={15} />
                    <Text strong>Node 堆内存</Text>
                  </div>
                  <div className={`monitor-overview-metric__value ${getProgressClass(heapPercent)}`}>
                    {heapPercent}%
                  </div>
                  <MetricMeter
                    value={heapPercent}
                    label="Node 堆内存使用率"
                    valueText={`${heapPercent}%`}
                    tone={getMeterTone(heapPercent)}
                  />
                  <div className="monitor-overview-metric__info">
                    <Text type="tertiary" size="small">
                      已用 {formatBytes(data.node.memoryUsage.heapUsed)}
                    </Text>
                    <Text type="tertiary" size="small">
                      共 {formatBytes(data.node.memoryUsage.heapTotal)}
                    </Text>
                  </div>
                </div>
                {data.http && (
                  <>
                    <div className="monitor-overview-metric monitor-overview-metric--plain">
                      <div className="monitor-overview-metric__header">
                        <Network size={15} />
                        <Text strong>QPS</Text>
                      </div>
                      <div className="monitor-overview-metric__value">{formatNumber(data.http.currentQps)}</div>
                      <div className="monitor-overview-metric__info">
                        <Text type="tertiary" size="small">
                          60s 均值 {data.http.qps.toFixed(2)}
                        </Text>
                        <Text type="tertiary" size="small">
                          60s 请求 {formatNumber(data.http.total)}
                        </Text>
                      </div>
                    </div>
                    <div className="monitor-overview-metric monitor-overview-metric--plain">
                      <div className="monitor-overview-metric__header">
                        <Activity size={15} />
                        <Text strong>错误率</Text>
                      </div>
                      <div className={`monitor-overview-metric__value ${getProgressClass(data.http.errorRate)}`}>
                        {data.http.errorRate}%
                      </div>
                      <div className="monitor-overview-metric__info">
                        <Text type="tertiary" size="small">
                          累计 4xx {formatNumber(data.http.total4xx)}
                        </Text>
                        <Text type="tertiary" size="small">
                          累计 5xx {formatNumber(data.http.total5xx)}
                        </Text>
                      </div>
                    </div>
                    <div className="monitor-overview-metric monitor-overview-metric--plain">
                      <div className="monitor-overview-metric__header">
                        <History size={15} />
                        <Text strong>P95 延迟</Text>
                      </div>
                      <div className="monitor-overview-metric__value">{data.http.p95} ms</div>
                      <div className="monitor-overview-metric__info">
                        <Text type="tertiary" size="small">
                          P50 {data.http.p50} ms
                        </Text>
                        <Text type="tertiary" size="small">
                          P99 {data.http.p99} ms
                        </Text>
                      </div>
                    </div>
                  </>
                )}
                {wsMetrics && (
                  <div className="monitor-overview-metric monitor-overview-metric--plain">
                    <div className="monitor-overview-metric__header">
                      <Wifi size={15} />
                      <Text strong>WS 连接</Text>
                    </div>
                    <div className="monitor-overview-metric__value">{formatNumber(wsMetrics.currentConnections)}</div>
                    <div className="monitor-overview-metric__info">
                      <Text type="tertiary" size="small">
                        在线用户 {formatNumber(wsMetrics.currentUsers)}
                      </Text>
                      <Text type="tertiary" size="small">
                        累计连接 {formatNumber(wsMetrics.totalConnects)}
                      </Text>
                    </div>
                  </div>
                )}
                {exceptionOverview && (
                  <button
                    type="button"
                    className="monitor-overview-metric monitor-overview-metric--plain monitor-overview-metric--link"
                    onClick={() => void navigate({ href: '/system/exception-logs' })}
                    aria-label="查看异常日志"
                  >
                    <div className="monitor-overview-metric__header">
                      <Bug size={15} />
                      <Text strong>异常日志（24h）</Text>
                    </div>
                    <div
                      className={`monitor-overview-metric__value${exceptionOverview.occurrences24h > 0 ? ' monitor-overview-metric__value--warn' : ''}`}
                    >
                      {formatNumber(exceptionOverview.occurrences24h)}
                    </div>
                    <div className="monitor-overview-metric__info">
                      <Text type="tertiary" size="small">
                        未处理 Issue {formatNumber(exceptionOverview.unresolved)}
                      </Text>
                      <Text type="tertiary" size="small">
                        今日新增 {formatNumber(exceptionOverview.newToday)}
                      </Text>
                    </div>
                  </button>
                )}
              </div>

              {chartData.length > 1 &&
                renderTrendChart(
                  'CPU / 内存 / 堆内存',
                  [
                    { dataKey: 'cpu', label: '系统CPU(%)', color: '#1677ff' },
                    { dataKey: 'mem', label: '内存(%)', color: '#52c41a' },
                    { dataKey: 'heap', label: 'Node堆(%)', color: '#722ed1' },
                    { dataKey: 'procCpu', label: '进程CPU(%)', color: '#fa8c16' },
                  ],
                  { unit: '%' },
                )}

              {chartData.length > 1 &&
                renderTrendChart(
                  'Event Loop 延迟',
                  [
                    { dataKey: 'loopLagMean', label: '均值(ms)', color: '#13c2c2' },
                    { dataKey: 'loopLagP99', label: 'P99(ms)', color: '#eb2f96' },
                  ],
                  { unit: 'ms' },
                )}

              <div className="monitor-overview-sys">
                <Descriptions
                  data={[
                    { key: '主机名', value: data.os.hostname },
                    { key: 'Node 版本', value: data.node.version },
                    { key: '操作系统', value: `${data.os.platform} ${data.os.release} (${data.os.arch})`, span: 2 },
                    { key: '系统运行时长', value: formatSecondsHuman(data.os.uptimeSeconds) },
                    { key: '进程运行时长', value: formatSecondsHuman(data.node.uptime) },
                    { key: '进程 PID', value: String(data.node.pid), span: 2 },
                  ]}
                  column={2}
                  layout="horizontal"
                  align="left"
                />
              </div>

              {data.topProcesses && (
                <>
                  <div className="monitor-section-title monitor-section-title--row">
                    <span>
                      <ListTree size={14} style={{ marginRight: 4, verticalAlign: '-2px' }} />
                      资源占用 Top 进程
                    </span>
                    <Button
                      size="small"
                      theme="borderless"
                      icon={<ExternalLink size={12} />}
                      onClick={() => void void navigate({ href: '/system/processes' })}
                    >
                      查看全部进程
                    </Button>
                  </div>
                  {renderTopProcesses(data.topProcesses)}
                </>
              )}
            </>
          ) : (
            renderRealtimePlaceholder()
          )}
        </TabPane>

        {/* ===== 观测汇总 ===== */}
        <TabPane
          tab={
            <span className="monitor-tab-label">
              <Activity size={14} />
              观测汇总
            </span>
          }
          itemKey="observability"
        >
          <ObservabilitySummaryPanel />
        </TabPane>

        {/* ===== 历史趋势 ===== */}
        <TabPane
          tab={
            <span className="monitor-tab-label">
              <History size={14} />
              历史趋势
            </span>
          }
          itemKey="history"
        >
          {renderHistoryTab()}
        </TabPane>

        {/* ===== CPU ===== */}
        <TabPane
          tab={
            <span className="monitor-tab-label">
              <Cpu size={14} />
              CPU
            </span>
          }
          itemKey="cpu"
        >
          {data ? (
            <>
              <Descriptions
                data={[
                  { key: '处理器型号', value: data.cpu.model, span: 2 },
                  { key: '核心数量', value: `${data.cpu.cores} 核` },
                  { key: '主频', value: `${data.cpu.speed} MHz` },
                  { key: '系统 CPU 使用率', value: `${data.cpu.usage}%` },
                  {
                    key: '进程 CPU 使用率',
                    value:
                      data.node.cpuUsagePercent === undefined
                        ? EMPTY_PLACEHOLDER
                        : `${data.node.cpuUsagePercent}%（单核满载=100%）`,
                  },
                  {
                    key: '系统负载 (1/5/15min)',
                    value: data.cpu.loadAvg.map((v) => v.toFixed(2)).join(' / '),
                    span: 2,
                  },
                ]}
                column={2}
                layout="horizontal"
                align="left"
              />

              {data.cpu.perCore && data.cpu.perCore.length > 0 && (
                <>
                  <div className="monitor-section-title">每核使用率</div>
                  <div className="monitor-percore-grid">
                    {data.cpu.perCore.map((core) => (
                      <div key={core.index} className="monitor-percore-item">
                        <div className="monitor-percore-item__head">
                          <Text strong size="small">
                            CPU{core.index}
                          </Text>
                          <Text type="tertiary" size="small">
                            {core.usage}%
                          </Text>
                        </div>
                        <MetricMeter
                          value={core.usage}
                          label={`CPU${core.index} 使用率`}
                          valueText={`${core.usage}%`}
                        />
                        <div className="monitor-percore-item__legend">
                          <span>
                            <i style={{ background: 'var(--semi-color-primary)' }} />
                            user {core.user}%
                          </span>
                          <span>
                            <i style={{ background: 'var(--semi-color-warning)' }} />
                            sys {core.system}%
                          </span>
                          <span>
                            <i style={{ background: 'var(--semi-color-text-3)' }} />
                            idle {core.idle}%
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {data.temperature && (data.temperature.cpu !== null || data.temperature.sensors.length > 0) && (
                <>
                  <div className="monitor-section-title">
                    <Thermometer size={14} style={{ marginRight: 4, verticalAlign: '-2px' }} />
                    温度传感器
                  </div>
                  <Descriptions
                    data={[
                      ...(data.temperature.cpu !== null
                        ? [{ key: 'CPU 温度', value: `${data.temperature.cpu} °C` }]
                        : []),
                      ...data.temperature.sensors.slice(0, 7).map((s) => ({ key: s.label, value: `${s.celsius} °C` })),
                    ]}
                    column={2}
                    layout="horizontal"
                    align="left"
                  />
                </>
              )}

              {chartData.length > 1 &&
                renderTrendChart(
                  'CPU 使用率趋势',
                  [
                    { dataKey: 'cpu', label: '系统 CPU(%)', color: '#1677ff' },
                    { dataKey: 'procCpu', label: '进程 CPU(%)', color: '#fa8c16' },
                  ],
                  { unit: '%' },
                )}
            </>
          ) : (
            renderRealtimePlaceholder()
          )}
        </TabPane>

        {/* ===== 内存 ===== */}
        <TabPane
          tab={
            <span className="monitor-tab-label">
              <MemoryStick size={14} />
              内存
            </span>
          }
          itemKey="mem"
        >
          {data ? (
            <>
              <Descriptions
                data={[
                  { key: '总内存', value: formatBytes(data.memory.total) },
                  { key: '已使用', value: formatBytes(data.memory.used) },
                  { key: '可用内存', value: formatBytes(data.memory.free) },
                  { key: '使用率', value: `${data.memory.usagePercent}%` },
                ]}
                column={2}
                layout="horizontal"
                align="left"
              />

              {data.memory.detail && (
                <>
                  <div className="monitor-section-title">Linux 内存明细</div>
                  <Descriptions
                    data={[
                      { key: 'MemAvailable', value: formatBytes(data.memory.detail.memAvailable) },
                      { key: 'Buffers', value: formatBytes(data.memory.detail.buffers) },
                      { key: 'Cached', value: formatBytes(data.memory.detail.cached) },
                      { key: 'Shared', value: formatBytes(data.memory.detail.shared) },
                      { key: 'Dirty', value: formatBytes(data.memory.detail.dirty) },
                      { key: 'Writeback', value: formatBytes(data.memory.detail.writeback) },
                    ]}
                    column={2}
                    layout="horizontal"
                    align="left"
                  />
                  <div className="monitor-section-title">Swap</div>
                  {data.memory.detail.swapTotal > 0 ? (
                    <Descriptions
                      data={[
                        { key: '总容量', value: formatBytes(data.memory.detail.swapTotal) },
                        {
                          key: '已使用',
                          value: formatBytes(data.memory.detail.swapTotal - data.memory.detail.swapFree),
                        },
                        { key: '可用', value: formatBytes(data.memory.detail.swapFree) },
                        { key: '使用率', value: `${data.memory.detail.swapUsagePercent}%` },
                        { key: 'SwapCached', value: formatBytes(data.memory.detail.swapCached) },
                      ]}
                      column={2}
                      layout="horizontal"
                      align="left"
                    />
                  ) : (
                    <Text type="tertiary" size="small">
                      未启用 Swap
                    </Text>
                  )}
                </>
              )}

              {chartData.length > 1 &&
                renderTrendChart(
                  '内存使用率趋势',
                  [
                    { dataKey: 'mem', label: '系统内存(%)', color: '#52c41a' },
                    { dataKey: 'heap', label: 'Node 堆(%)', color: '#722ed1' },
                  ],
                  { unit: '%' },
                )}
            </>
          ) : (
            renderRealtimePlaceholder()
          )}
        </TabPane>

        {/* ===== 磁盘 ===== */}
        <TabPane
          tab={
            <span className="monitor-tab-label">
              <HardDrive size={14} />
              磁盘
            </span>
          }
          itemKey="disk"
        >
          {data ? <>{renderDiskTab(data)}</> : renderRealtimePlaceholder()}
        </TabPane>

        {/* ===== 网络（无指标平台隐藏，如 Windows） ===== */}
        {(!data || data.network.length > 0) && (
          <TabPane
            tab={
              <span className="monitor-tab-label">
                <Wifi size={14} />
                网络
              </span>
            }
            itemKey="net"
          >
            {data ? (
              <>
                <>
                  <table className="monitor-slow-table">
                    <thead>
                      <tr>
                        <th>接口</th>
                        <th>下行</th>
                        <th>上行</th>
                        <th>已接收</th>
                        <th>已发送</th>
                        <th>包 (rx/tx)</th>
                        <th>错误 (rx/tx)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.network.map((n) => (
                        <tr key={n.name}>
                          <td>
                            <Text strong>{n.name}</Text>
                          </td>
                          <td>{formatBitrate(n.rxBps)}</td>
                          <td>{formatBitrate(n.txBps)}</td>
                          <td>{formatBytes(n.rxBytes)}</td>
                          <td>{formatBytes(n.txBytes)}</td>
                          <td>
                            {formatNumber(n.rxPackets)} / {formatNumber(n.txPackets)}
                          </td>
                          <td>
                            {formatNumber(n.rxErrors)} / {formatNumber(n.txErrors)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {chartData.length > 1 &&
                    renderTrendChart('网络吞吐（汇总）', [
                      { dataKey: 'netRxBps', label: '下行 (B/s)', color: '#1677ff' },
                      { dataKey: 'netTxBps', label: '上行 (B/s)', color: '#fa8c16' },
                    ])}
                </>
              </>
            ) : (
              renderRealtimePlaceholder()
            )}
          </TabPane>
        )}

        {/* ===== Node.js ===== */}
        <TabPane
          tab={
            <span className="monitor-tab-label">
              <Server size={14} />
              Node.js
            </span>
          }
          itemKey="node"
        >
          {data ? (
            <>
              <Descriptions
                data={[
                  { key: '进程 PID', value: String(data.node.pid) },
                  { key: 'Node 版本', value: data.node.version },
                  { key: '进程运行时长', value: formatSecondsHuman(data.node.uptime) },
                  { key: '堆内存使用率', value: `${heapPercent}%` },
                  { key: 'RSS 内存', value: formatBytes(data.node.memoryUsage.rss) },
                  { key: '堆内存总量', value: formatBytes(data.node.memoryUsage.heapTotal) },
                  { key: '堆内存已用', value: formatBytes(data.node.memoryUsage.heapUsed) },
                  { key: 'external', value: formatBytes(data.node.memoryUsage.external) },
                  {
                    key: '进程 CPU%',
                    value:
                      data.node.cpuUsagePercent === undefined ? EMPTY_PLACEHOLDER : `${data.node.cpuUsagePercent}%`,
                  },
                ]}
                column={2}
                layout="horizontal"
                align="left"
              />

              {data.node.eventLoop && (
                <>
                  <div className="monitor-section-title">Event Loop 延迟</div>
                  <Descriptions
                    data={[
                      { key: '均值', value: `${data.node.eventLoop.meanMs} ms` },
                      { key: 'P50', value: `${data.node.eventLoop.p50Ms} ms` },
                      { key: 'P95', value: `${data.node.eventLoop.p95Ms} ms` },
                      { key: 'P99', value: `${data.node.eventLoop.p99Ms} ms` },
                      { key: '最大值', value: `${data.node.eventLoop.maxMs} ms` },
                      { key: '标准差', value: `${data.node.eventLoop.stddevMs} ms` },
                    ]}
                    column={2}
                    layout="horizontal"
                    align="left"
                  />
                </>
              )}

              {data.node.gc && (
                <>
                  <div className="monitor-section-title">垃圾回收（GC）</div>
                  <Descriptions
                    data={[
                      { key: '累计次数', value: formatNumber(data.node.gc.totalCount) },
                      { key: '累计耗时', value: `${data.node.gc.totalDurationMs.toFixed(2)} ms` },
                      ...(gcRate
                        ? [
                            { key: '近 1 分钟次数（估算）', value: `${gcRate.countPerMin} 次/分` },
                            { key: '近 1 分钟耗时（估算）', value: `${gcRate.durationMsPerMin} ms/分` },
                          ]
                        : []),
                      ...Object.entries(data.node.gc.byKind).map(([kind, v]) => ({
                        key: kind,
                        value: `${formatNumber(v.count)} 次 / ${v.durationMs.toFixed(2)} ms`,
                      })),
                    ]}
                    column={2}
                    layout="horizontal"
                    align="left"
                  />
                </>
              )}

              {data.node.heapSpaces && data.node.heapSpaces.length > 0 && (
                <>
                  <div className="monitor-section-title">V8 堆空间</div>
                  <table className="monitor-slow-table">
                    <thead>
                      <tr>
                        <th>空间</th>
                        <th>已用</th>
                        <th>容量</th>
                        <th>可用</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.node.heapSpaces.map((s) => (
                        <tr key={s.name}>
                          <td>{s.name}</td>
                          <td>{formatBytes(s.used)}</td>
                          <td>{formatBytes(s.size)}</td>
                          <td>{formatBytes(s.available)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}

              {data.node.resourceUsage && (
                <>
                  <div className="monitor-section-title">资源使用</div>
                  <Descriptions
                    data={[
                      {
                        key: '用户态 CPU 时间',
                        value: `${(data.node.resourceUsage.userCPUMicros / 1000).toFixed(0)} ms`,
                      },
                      {
                        key: '内核态 CPU 时间',
                        value: `${(data.node.resourceUsage.systemCPUMicros / 1000).toFixed(0)} ms`,
                      },
                      { key: '峰值 RSS', value: formatBytes(data.node.resourceUsage.maxRssBytes) },
                      {
                        key: '文件读 / 写',
                        value: `${formatNumber(data.node.resourceUsage.fsRead)} / ${formatNumber(data.node.resourceUsage.fsWrite)}`,
                      },
                      { key: '主动上下文切换', value: formatNumber(data.node.resourceUsage.voluntaryContextSwitches) },
                      {
                        key: '被动上下文切换',
                        value: formatNumber(data.node.resourceUsage.involuntaryContextSwitches),
                      },
                    ]}
                    column={2}
                    layout="horizontal"
                    align="left"
                  />
                </>
              )}
            </>
          ) : (
            renderRealtimePlaceholder()
          )}
        </TabPane>

        {/* ===== HTTP ===== */}
        <TabPane
          tab={
            <span className="monitor-tab-label">
              <Network size={14} />
              HTTP
            </span>
          }
          itemKey="http"
        >
          {data ? <>{renderHttpTab(data.http)}</> : renderRealtimePlaceholder()}
        </TabPane>

        {/* ===== 数据库 ===== */}
        <TabPane
          tab={
            <span className="monitor-tab-label">
              <Database size={14} />
              数据库
            </span>
          }
          itemKey="db"
        >
          {data ? (
            <>
              {data.database ? (
                <>
                  <Descriptions
                    data={[
                      { key: '数据库名称', value: data.database.name },
                      { key: '数据库大小', value: formatBytes(data.database.size) },
                      { key: '数据表数量', value: `${data.database.tableCount} 张` },
                      { key: '总连接数', value: String(data.database.totalConnections) },
                      ...(data.database.connectionStates
                        ? [
                            { key: '活跃连接 (active)', value: String(data.database.connectionStates.active) },
                            { key: '空闲连接 (idle)', value: String(data.database.connectionStates.idle) },
                            { key: '事务中空闲', value: String(data.database.connectionStates.idleInTransaction) },
                            { key: '其他状态', value: String(data.database.connectionStates.other) },
                          ]
                        : []),
                      ...(data.database.cacheHit
                        ? [
                            {
                              key: '缓存命中率',
                              value: `${data.database.cacheHit.ratio}% (${formatNumber(data.database.cacheHit.blksHit)} / ${formatNumber(data.database.cacheHit.blksHit + data.database.cacheHit.blksRead)})`,
                              span: 2,
                            },
                          ]
                        : []),
                      ...(data.database.transactions
                        ? [
                            { key: '提交事务', value: formatNumber(data.database.transactions.commit) },
                            { key: '回滚事务', value: formatNumber(data.database.transactions.rollback) },
                            { key: '死锁次数', value: formatNumber(data.database.transactions.deadlocks) },
                            { key: '临时文件字节', value: formatBytes(data.database.transactions.tempBytes) },
                          ]
                        : []),
                    ]}
                    column={2}
                    layout="horizontal"
                    align="left"
                  />
                  <div className="monitor-section-title">慢查询 Top 5</div>
                  {renderSlowQueries(data.database.slowQueries, data.database.slowQueriesAvailable)}
                  {chartData.length > 1 &&
                    renderTrendChart('数据库连接数趋势', [
                      { dataKey: 'dbConnections', label: '连接数', color: '#3b82f6' },
                    ])}
                </>
              ) : (
                <Text type="tertiary">数据库信息不可用</Text>
              )}
            </>
          ) : (
            renderRealtimePlaceholder()
          )}
        </TabPane>

        {/* ===== Redis ===== */}
        <TabPane
          tab={
            <span className="monitor-tab-label">
              <Layers size={14} />
              Redis
            </span>
          }
          itemKey="redis"
        >
          {data ? (
            <>
              {data.redis ? (
                (() => {
                  const r = data.redis!;
                  const commandStats = r.commandStats ?? [];
                  const commandTotalCalls = commandStats.reduce((sum, item) => sum + item.calls, 0);
                  const topCommandStats = commandStats.slice(0, 8);
                  const otherCommandCalls = commandStats.slice(8).reduce((sum, item) => sum + item.calls, 0);
                  const commandPieData = [
                    ...topCommandStats.map((item) => ({ command: item.command, calls: item.calls })),
                    ...(otherCommandCalls > 0 ? [{ command: '其他', calls: otherCommandCalls }] : []),
                  ];
                  const commandPieSpec = makePieSpec({
                    data: commandPieData,
                    categoryField: 'command',
                    valueField: 'calls',
                    palette,
                    donut: true,
                    legend: false,
                    label: 'percent',
                    labelFontSize: 10,
                    labelLine: false,
                    indicator: { title: formatNumber(commandTotalCalls), subtitle: '累计调用' },
                    indicatorTitleFontSize: 22,
                    tooltipKey: '调用次数',
                    valueFormatter: (value) => formatNumber(value),
                  });
                  const memoryPeak = r.usedMemoryPeak ?? 0;
                  const hasMemoryLimit = r.maxMemory > 0;
                  const rdbStatusColor =
                    r.rdbLastBgsaveStatus === 'ok' ? 'green' : r.rdbLastBgsaveStatus === 'err' ? 'red' : 'grey';
                  const aofStatusColor =
                    r.aofLastWriteStatus === 'ok' ? 'green' : r.aofLastWriteStatus === 'err' ? 'red' : 'grey';
                  const aofRewriteStatusColor =
                    r.aofLastBgrewriteStatus === 'ok' ? 'green' : r.aofLastBgrewriteStatus === 'err' ? 'red' : 'grey';
                  const basicGroups: Array<{ title: string; items: Array<{ key: string; value: ReactNode }> }> = [
                    {
                      title: '服务',
                      items: [
                        { key: '版本', value: r.version },
                        { key: '运行模式', value: r.mode ?? 'Unknown' },
                        { key: '端口', value: r.port ? String(r.port) : 'N/A' },
                        { key: '当前数据库', value: r.currentDb === undefined ? 'N/A' : `db${r.currentDb}` },
                        { key: '角色', value: r.role },
                        { key: '运行时长', value: formatSecondsHuman(r.uptimeSeconds) },
                      ],
                    },
                    {
                      title: '客户端',
                      items: [
                        { key: '已连接客户端', value: formatNumber(r.connectedClients) },
                        ...(r.maxClients === undefined
                          ? []
                          : [{ key: '最大客户端数', value: formatNumber(r.maxClients) }]),
                        { key: '阻塞客户端', value: formatNumber(r.blockedClients) },
                        { key: '拒绝连接数', value: formatNumber(r.rejectedConnections) },
                      ],
                    },
                    {
                      title: '资源',
                      items: [
                        {
                          key: 'Redis 进程 CPU',
                          value: r.usedCpuSeconds === undefined ? 'N/A' : `${r.usedCpuSeconds.toFixed(2)} 秒`,
                        },
                        {
                          key: '网络入口/出口',
                          value: `${formatBitrate((r.networkInputKbps ?? 0) * 1024)} / ${formatBitrate((r.networkOutputKbps ?? 0) * 1024)}`,
                        },
                        { key: '已用内存', value: r.usedMemoryHuman },
                        ...(memoryPeak > 0 ? [{ key: '内存峰值', value: formatBytes(memoryPeak) }] : []),
                        { key: 'RSS 内存', value: formatBytes(r.usedMemoryRss) },
                        { key: '碎片率', value: r.memFragmentationRatio.toFixed(2) },
                        { key: '最大内存', value: hasMemoryLimit ? formatBytes(r.maxMemory) : '未限制' },
                        { key: '淘汰策略', value: r.maxMemoryPolicy },
                      ],
                    },
                    {
                      title: '持久化',
                      items: [
                        { key: 'AOF', value: r.aofEnabled ? '已启用' : '未启用' },
                        ...(r.aofEnabled
                          ? [
                              {
                                key: 'AOF 写入状态',
                                value: <Tag color={aofStatusColor}>{r.aofLastWriteStatus ?? 'unknown'}</Tag>,
                              },
                              {
                                key: 'AOF 重写状态',
                                value: <Tag color={aofRewriteStatusColor}>{r.aofLastBgrewriteStatus ?? 'unknown'}</Tag>,
                              },
                              { key: 'AOF 当前大小', value: formatBytes(r.aofCurrentSize ?? 0) },
                            ]
                          : []),
                        {
                          key: 'RDB 状态',
                          value: <Tag color={rdbStatusColor}>{r.rdbLastBgsaveStatus ?? 'unknown'}</Tag>,
                        },
                        ...(r.rdbLastSaveTime > 0
                          ? [
                              {
                                key: 'RDB 最近保存',
                                value: (
                                  <DateTimeText
                                    value={new Date(r.rdbLastSaveTime * 1000)}
                                    mode="absolute"
                                    className="monitor-redis-nowrap"
                                  />
                                ),
                              },
                            ]
                          : []),
                        ...(r.rdbLastBgsaveTimeSec === undefined
                          ? []
                          : [{ key: 'RDB 上次耗时', value: `${r.rdbLastBgsaveTimeSec} 秒` }]),
                        { key: '距上次保存变更', value: formatNumber(r.rdbChangesSinceLastSave) },
                        ...(r.masterLinkStatus ? [{ key: '主从链路', value: r.masterLinkStatus }] : []),
                      ],
                    },
                  ];
                  return (
                    <>
                      {/* 基本信息：按类别平铺展示，不使用卡片 */}
                      <div className="monitor-section-title">基本信息</div>
                      <div className="monitor-redis-basic">
                        {basicGroups.map((group) => (
                          <section key={group.title} className="monitor-redis-basic__group">
                            <div className="monitor-redis-basic__group-title">{group.title}</div>
                            <Descriptions data={group.items} column={1} layout="horizontal" align="left" />
                          </section>
                        ))}
                      </div>

                      {/* 命令统计 */}
                      <div className="monitor-section-title">命令统计</div>
                      {commandStats.length === 0 ? (
                        <Text type="tertiary" size="small">
                          暂无命令统计
                        </Text>
                      ) : (
                        <div className="monitor-redis-command-grid">
                          <div className="monitor-redis-command-chart">
                            <PieChart {...commandPieSpec} options={chartOptions} height={260} />
                          </div>
                          <div className="monitor-redis-command-table-wrap">
                            <table className="monitor-slow-table monitor-redis-command-table">
                              <thead>
                                <tr>
                                  <th>命令</th>
                                  <th>调用次数</th>
                                  <th>占比</th>
                                  <th>平均耗时</th>
                                  <th>失败/拒绝</th>
                                </tr>
                              </thead>
                              <tbody>
                                {topCommandStats.map((item) => (
                                  <tr key={item.command}>
                                    <td>
                                      <code>{item.command}</code>
                                    </td>
                                    <td>{formatNumber(item.calls)}</td>
                                    <td>
                                      {commandTotalCalls > 0
                                        ? `${((item.calls / commandTotalCalls) * 100).toFixed(1)}%`
                                        : '-'}
                                    </td>
                                    <td>{item.usecPerCall.toFixed(2)} µs</td>
                                    <td>{`${formatNumber(item.failedCalls ?? 0)} / ${formatNumber(item.rejectedCalls ?? 0)}`}</td>
                                  </tr>
                                ))}
                                {otherCommandCalls > 0 && (
                                  <tr>
                                    <td>
                                      <code>其他</code>
                                    </td>
                                    <td>{formatNumber(otherCommandCalls)}</td>
                                    <td>
                                      {commandTotalCalls > 0
                                        ? `${((otherCommandCalls / commandTotalCalls) * 100).toFixed(1)}%`
                                        : '-'}
                                    </td>
                                    <td>-</td>
                                    <td>-</td>
                                  </tr>
                                )}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}

                      <div className="monitor-section-title">慢日志（最近 10 条）</div>
                      {renderRedisSlowLog(r.slowLog)}

                      {chartData.length > 1 && (
                        <div className="monitor-history-grid">
                          {renderTrendChart(
                            'Redis 内存趋势',
                            [{ dataKey: 'redisMemBytes', label: '已用内存', color: '#a855f7' }],
                            { bytes: true },
                          )}
                          {renderTrendChart(
                            'Redis 命中率趋势（采样窗口）',
                            [{ dataKey: 'redisHitRate', label: '命中率(%)', color: '#22c55e' }],
                            { unit: '%' },
                          )}
                          {renderTrendChart(
                            'Redis 进程 CPU 使用率',
                            [{ dataKey: 'redisCpuPercent', label: 'CPU(%)', color: '#f59e0b' }],
                            { unit: '%' },
                          )}
                          {renderTrendChart(
                            'Redis Ops/s',
                            [{ dataKey: 'redisOpsPerSec', label: 'Ops/s', color: '#3b82f6' }],
                            { unit: ' ops/s' },
                          )}
                          {renderTrendChart(
                            'Redis 网络吞吐',
                            [
                              { dataKey: 'redisNetRxBps', label: '入口', color: '#22c55e' },
                              { dataKey: 'redisNetTxBps', label: '出口', color: '#ef4444' },
                            ],
                            { bitrate: true },
                          )}
                        </div>
                      )}
                    </>
                  );
                })()
              ) : (
                <Text type="tertiary">Redis 信息不可用</Text>
              )}
            </>
          ) : (
            renderRealtimePlaceholder()
          )}
        </TabPane>

        <TabPane
          tab={
            <span className="monitor-tab-label">
              <Activity size={14} />
              WebSocket
            </span>
          }
          itemKey="ws"
        >
          {data ? (
            <>
              {wsMetrics ? (
                <>
                  <Descriptions
                    data={[
                      { key: '当前连接数', value: formatNumber(wsMetrics.currentConnections) },
                      { key: '在线用户数', value: formatNumber(wsMetrics.currentUsers) },
                      { key: '累计连接', value: formatNumber(wsMetrics.totalConnects) },
                      { key: '累计断开', value: formatNumber(wsMetrics.totalDisconnects) },
                      { key: '累计发送消息', value: formatNumber(wsMetrics.totalSent) },
                      { key: '累计接收消息', value: formatNumber(wsMetrics.totalRecv) },
                    ]}
                    column={2}
                    layout="horizontal"
                    align="left"
                  />
                  <div className="monitor-section-title">当前在线连接（{wsMetrics.connections.length}）</div>
                  <Table
                    size="small"
                    bordered
                    dataSource={wsMetrics.connections}
                    rowKey="connId"
                    pagination={
                      wsMetrics.connections.length > 10
                        ? {
                            ...connectionsPagination,
                            showSizeChanger: true,
                            pageSizeOpts: TABLE_PAGE_SIZE_OPTIONS,
                          }
                        : false
                    }
                    empty={<Text type="tertiary">暂无在线连接</Text>}
                    columns={[
                      {
                        title: '用户',
                        dataIndex: 'userId',
                        render: (_: unknown, r: WsConnection) => (
                          <span>
                            {r.nickname || r.username || EMPTY_PLACEHOLDER}{' '}
                            <Text type="tertiary" size="small">
                              #{r.userId}
                            </Text>
                          </span>
                        ),
                      },
                      {
                        title: 'Token',
                        dataIndex: 'tokenId',
                        render: (v: string) => (
                          <Text type="tertiary" size="small">
                            {v.slice(0, 8)}…
                          </Text>
                        ),
                      },
                      dateTimeColumn('建立时间', 'connectedAt'),
                      dateTimeColumn('最近活动', 'lastActivityAt'),
                      {
                        title: '已持续',
                        dataIndex: 'connectedAt',
                        align: 'right' as const,
                        key: 'duration',
                        render: (v: number) => formatSecondsHuman((Date.now() - v) / 1000),
                      },
                      {
                        title: '发送',
                        dataIndex: 'sent',
                        align: 'right' as const,
                        render: (v: number) => formatNumber(v),
                      },
                      {
                        title: '接收',
                        dataIndex: 'recv',
                        align: 'right' as const,
                        render: (v: number) => formatNumber(v),
                      },
                    ]}
                  />
                  <div className="monitor-section-title">最近断开（最多 50 条）</div>
                  <Table
                    size="small"
                    bordered
                    dataSource={wsMetrics.recentDisconnects}
                    rowKey={(r) => (r ? `${r.connId}-${r.at}` : '')}
                    pagination={
                      wsMetrics.recentDisconnects.length > 10
                        ? {
                            ...disconnectsPagination,
                            showSizeChanger: true,
                            pageSizeOpts: TABLE_PAGE_SIZE_OPTIONS,
                          }
                        : false
                    }
                    empty={<Text type="tertiary">暂无断开记录</Text>}
                    columns={[
                      {
                        title: '用户',
                        dataIndex: 'userId',
                        render: (_: unknown, r: WsDisconnect) => (
                          <span>
                            {r.nickname || r.username || EMPTY_PLACEHOLDER}{' '}
                            <Text type="tertiary" size="small">
                              #{r.userId}
                            </Text>
                          </span>
                        ),
                      },
                      dateTimeColumn('断开时间', 'at'),
                      {
                        title: '原因',
                        dataIndex: 'reason',
                        render: (v: string) => <Tag size="small">{v || EMPTY_PLACEHOLDER}</Tag>,
                      },
                      { title: '持续时长', dataIndex: 'duration', render: (v: number) => formatSecondsHuman(v / 1000) },
                      {
                        title: '发送',
                        dataIndex: 'sent',
                        align: 'right' as const,
                        render: (v: number) => formatNumber(v),
                      },
                      {
                        title: '接收',
                        dataIndex: 'recv',
                        align: 'right' as const,
                        render: (v: number) => formatNumber(v),
                      },
                    ]}
                  />
                </>
              ) : (
                <Text type="tertiary">WebSocket 监控数据不可用</Text>
              )}
            </>
          ) : (
            renderRealtimePlaceholder()
          )}
        </TabPane>
      </Tabs>
    );
  }

  return (
    <div className="monitor-page">
      <div className="responsive-toolbar monitor-header">
        <div className="monitor-header__actions">
          <Tooltip content={refreshStatusText}>
            <span
              role="status"
              aria-label={refreshStatusText}
              tabIndex={0}
              className={`monitor-refresh-status monitor-refresh-status--${refreshStatus}`}
            >
              <span className={`monitor-sse-dot monitor-sse-dot--${refreshStatus}`} />
            </span>
          </Tooltip>
          {updatedAt > 0 && (
            <Text type="tertiary" size="small">
              {isHistory ? '查询时间' : '数据更新时间'}：<DateTimeText value={updatedAt} mode="absolute" />
            </Text>
          )}
          {isHistory && latestHistoryPeriod && (
            <Text type="tertiary" size="small">
              最新数据时段：
              <DateTimeText value={latestHistoryPeriod} mode="absolute" />
            </Text>
          )}
          <Select
            aria-label="更新方式"
            value={refreshInterval}
            onChange={(v) => setRefreshInterval(Number(v))}
            optionList={refreshOptions}
            className="monitor-refresh-select"
            size="small"
          />
          <Button
            icon={<RefreshCw size={14} />}
            onClick={() => void refresh()}
            loading={loading}
            theme="light"
            size="small"
          >
            刷新
          </Button>
        </div>
      </div>
      {errorMessage && (
        <Banner type="danger" description={errorMessage} closeIcon={null} className="monitor-refresh-error" />
      )}
      {renderContent()}
    </div>
  );
}
