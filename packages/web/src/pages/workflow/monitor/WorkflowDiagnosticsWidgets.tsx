import { useEffect, useState, type ReactNode } from 'react';
import { Button, List, Space, Tooltip, Typography } from '@douyinfe/semi-ui';
import { ArrowDownRight, ArrowUpRight, CheckCircle2, Minus, Stethoscope } from 'lucide-react';
import type {
  WorkflowEngineComponent,
  WorkflowEngineHistogramBucket,
  WorkflowEngineIntrospection,
  WorkflowEngineQueueSnapshot,
  WorkflowEngineRuntimeIssue,
} from '@zenith/shared/workflow';
import { DataBar } from '@/components/data-viz/DataBar';
import type { ChartPalette } from '@/components/charts';
import { formatDurationMs } from '@/utils/format';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import {
  formatAge,
  issueTag,
  QUEUE_SEGMENTS,
  REF_TYPE_LABEL,
  renderComponentIcon,
  statusColor,
  statusTag,
} from './diagnostics-helpers';

/** 工作流引擎诊断页展示子组件（原 WorkflowEngineDiagnosticsView.tsx 内嵌）。 */
export function SectionTitle({
  icon,
  title,
  desc,
  extra,
}: Readonly<{ icon: ReactNode; title: string; desc?: string; extra?: ReactNode }>) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
      {icon}
      <Typography.Text strong>{title}</Typography.Text>
      {desc && (
        <Typography.Text type="tertiary" size="small">
          {desc}
        </Typography.Text>
      )}
      {extra && <div style={{ marginLeft: 'auto' }}>{extra}</div>}
    </div>
  );
}

export function HealthRadial({ score, palette }: Readonly<{ score: number; palette: ChartPalette }>) {
  const band =
    score >= 90
      ? { label: '正常', color: palette.success }
      : score >= 70
        ? { label: '关注', color: palette.warning }
        : { label: '严重', color: palette.danger };
  const frac = Math.max(0, Math.min(1, score / 100));
  const r = 60;
  const cx = 80;
  const cy = 80;
  const arc = (start: number, end: number) => {
    const x0 = cx + r * Math.cos(start);
    const y0 = cy - r * Math.sin(start);
    const x1 = cx + r * Math.cos(end);
    const y1 = cy - r * Math.sin(end);
    const large = Math.abs(end - start) > Math.PI ? 1 : 0;
    return `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`;
  };
  return (
    <svg width={160} height={102} viewBox="0 0 160 102" role="img" aria-label={`健康分 ${score}`}>
      <path d={arc(Math.PI, 0)} fill="none" stroke={palette.fill1} strokeWidth={11} strokeLinecap="round" />
      <path
        d={arc(Math.PI, Math.PI * (1 - frac))}
        fill="none"
        stroke={band.color}
        strokeWidth={11}
        strokeLinecap="round"
      />
      <text x={cx} y={cy - 6} textAnchor="middle" fontSize={32} fontWeight={700} fill={palette.text0}>
        {score}
      </text>
      <text x={cx} y={cy + 16} textAnchor="middle" fontSize={12} fill={palette.text2}>
        健康分 · {band.label}
      </text>
    </svg>
  );
}

export function MicroStat({
  label,
  value,
  color,
}: Readonly<{ label: string; value: number | string; color?: string }>) {
  return (
    <div style={{ minWidth: 0, padding: '4px 0' }}>
      <Typography.Text type="tertiary" size="small" ellipsis={{ showTooltip: true }}>
        {label}
      </Typography.Text>
      <div style={{ fontSize: 16, fontWeight: 600, color, lineHeight: 1.3 }}>{value}</div>
    </div>
  );
}

/** 同比变化 chip：invert=true 表示数值越低越好（错误/延迟），用于上色。 */
export function DeltaChip({
  current,
  prev,
  invert,
  palette,
  suffix,
}: Readonly<{ current: number; prev: number; invert?: boolean; palette: ChartPalette; suffix?: string }>) {
  if (prev <= 0 && current <= 0) return null;
  const diff = current - prev;
  const pct = prev > 0 ? (diff / prev) * 100 : current > 0 ? 100 : 0;
  if (Math.abs(pct) < 0.5) {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, color: palette.text2, fontSize: 11 }}>
        <Minus size={11} /> 持平
      </span>
    );
  }
  const up = diff > 0;
  const bad = invert ? up : !up;
  const color = bad ? palette.danger : palette.success;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      style={{ display: 'inline-flex', alignItems: 'center', gap: 2, color, fontSize: 11 }}
      title="对比前一个 24h 窗口"
    >
      <Icon size={11} />
      {Math.abs(pct).toFixed(0)}%{suffix ?? ''}
    </span>
  );
}

/** 黄金信号指标：外层 StatGrid 提供竖线分隔与内边距，这里不画外壳 */
export function GoldenTile({
  icon,
  label,
  value,
  accent,
  sub,
  delta,
}: Readonly<{ icon: ReactNode; label: string; value: ReactNode; accent?: string; sub: ReactNode; delta?: ReactNode }>) {
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {icon}
        <Typography.Text type="tertiary" size="small">
          {label}
        </Typography.Text>
        {delta && <span style={{ marginLeft: 'auto' }}>{delta}</span>}
      </div>
      <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4, color: accent, lineHeight: 1.2 }}>{value}</div>
      <Typography.Text
        type="tertiary"
        size="small"
        ellipsis={{ showTooltip: true }}
        style={{ display: 'block', marginTop: 2 }}
      >
        {sub}
      </Typography.Text>
    </div>
  );
}

export function ScoreBreakdown({
  data,
  palette,
}: Readonly<{ data: WorkflowEngineIntrospection; palette: ChartPalette }>) {
  const items = data.telemetry.scoreBreakdown;
  return (
    <div style={{ padding: 12, maxWidth: 280 }}>
      <Typography.Text strong>健康分构成</Typography.Text>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          margin: '8px 0',
          paddingBottom: 6,
          borderBottom: '1px solid var(--semi-color-border)',
        }}
      >
        <Typography.Text type="tertiary" size="small">
          满分基线
        </Typography.Text>
        <Typography.Text size="small">100</Typography.Text>
      </div>
      {items.length === 0 ? (
        <Typography.Text type="tertiary" size="small">
          未发现扣分项，引擎处于满分健康状态。
        </Typography.Text>
      ) : (
        items.map((f) => (
          <div
            key={f.reason}
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '3px 0' }}
          >
            <Typography.Text size="small">{f.reason}</Typography.Text>
            <Typography.Text
              size="small"
              strong
              style={{ color: f.severity === 'critical' ? palette.danger : palette.warning }}
            >
              -{f.delta}
            </Typography.Text>
          </div>
        ))
      )}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          marginTop: 8,
          paddingTop: 6,
          borderTop: '1px solid var(--semi-color-border)',
        }}
      >
        <Typography.Text strong size="small">
          当前健康分
        </Typography.Text>
        <Typography.Text strong size="small">
          {data.telemetry.healthScore}
        </Typography.Text>
      </div>
      <Typography.Text type="tertiary" size="small" style={{ display: 'block', marginTop: 6 }}>
        判定阈值：≥{data.thresholds.healthWarn} 正常 · ≥{data.thresholds.healthCritical} 关注
      </Typography.Text>
    </div>
  );
}

export function HistogramBars({
  buckets,
  color,
}: Readonly<{ buckets: WorkflowEngineHistogramBucket[]; color: string }>) {
  const max = Math.max(1, ...buckets.map((b) => b.count));
  const total = buckets.reduce((s, b) => s + b.count, 0);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {buckets.map((b) => (
        <div key={b.label} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Typography.Text type="tertiary" size="small" style={{ width: 64, minWidth: 64, textAlign: 'right' }}>
            {b.label}
          </Typography.Text>
          <DataBar
            value={b.count}
            max={max}
            color={color}
            fillOpacity={0.85}
            height={12}
            track="var(--semi-color-fill-0)"
            style={{ flex: 1, minWidth: 0 }}
          />
          <Typography.Text size="small" style={{ width: 64, minWidth: 64 }}>
            {b.count}
            <Typography.Text type="tertiary" size="small">
              {total > 0 ? ` ${Math.round((b.count / total) * 100)}%` : ''}
            </Typography.Text>
          </Typography.Text>
        </div>
      ))}
    </div>
  );
}

export function ApdexBar({ data, palette }: Readonly<{ data: WorkflowEngineIntrospection; palette: ChartPalette }>) {
  const a = data.telemetry.apdex;
  if (a.total === 0) {
    return (
      <Typography.Text type="tertiary" size="small">
        近 24h 暂无成功事件样本
      </Typography.Text>
    );
  }
  const seg = [
    { v: a.satisfied, color: palette.success, label: '满意' },
    { v: a.tolerating, color: palette.warning, label: '容忍' },
    { v: a.frustrated, color: palette.danger, label: '沮丧' },
  ];
  const scoreColor =
    a.score == null
      ? palette.text1
      : a.score >= 0.94
        ? palette.success
        : a.score >= 0.85
          ? palette.warning
          : palette.danger;
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
        <Typography.Text strong style={{ fontSize: 20, color: scoreColor }}>
          {a.score != null ? a.score.toFixed(2) : EMPTY_PLACEHOLDER}
        </Typography.Text>
        <Typography.Text type="tertiary" size="small">
          Apdex · T={a.thresholdMs}ms
        </Typography.Text>
      </div>
      <div
        style={{
          display: 'flex',
          height: 12,
          borderRadius: 'var(--semi-border-radius-small)',
          overflow: 'hidden',
          background: 'var(--semi-color-fill-0)',
        }}
      >
        {seg.map(
          (s) =>
            s.v > 0 && (
              <div
                key={s.label}
                title={`${s.label} ${s.v}`}
                style={{ width: `${(s.v / a.total) * 100}%`, background: s.color }}
              />
            ),
        )}
      </div>
      <Space spacing={12} style={{ marginTop: 6 }}>
        {seg.map((s) => (
          <Space key={s.label} spacing={4} align="center">
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 'var(--semi-border-radius-small)',
                background: s.color,
                display: 'inline-block',
              }}
            />
            <Typography.Text type="tertiary" size="small">
              {s.label} {s.v}
            </Typography.Text>
          </Space>
        ))}
      </Space>
      {/* 低分不等于引擎差：延迟口径是事件作业入库到落终态，默认 T=100ms 对后台投递本身偏紧 */}
      <Typography.Text type="tertiary" size="small" style={{ display: 'block', marginTop: 6 }}>
        满意 ≤ {formatDurationMs(a.thresholdMs)} · 容忍 ≤ {formatDurationMs(a.thresholdMs * 4)} · 沮丧 &gt;{' '}
        {formatDurationMs(a.thresholdMs * 4)}
        ；口径为事件作业入库到落终态（含排队），阈值可在「系统设置 → 工作流引擎」调整
      </Typography.Text>
    </div>
  );
}

export function QueueSaturation({
  queues,
  palette,
}: Readonly<{ queues: WorkflowEngineQueueSnapshot[]; palette: ChartPalette }>) {
  const segColor: Record<string, string> = {
    ready: palette.primary,
    running: palette.active,
    delayed: palette.warning,
    failed: palette.danger,
  };
  const totals = queues.map((q) => q.ready + q.running + q.delayed + q.failed);
  const max = Math.max(1, ...totals);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <Space spacing={16} wrap style={{ marginBottom: 2 }}>
        {QUEUE_SEGMENTS.map((seg) => (
          <Space key={seg.key} spacing={4} align="center">
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 'var(--semi-border-radius-small)',
                background: segColor[seg.key],
                display: 'inline-block',
              }}
            />
            <Typography.Text type="tertiary" size="small">
              {seg.label}
            </Typography.Text>
          </Space>
        ))}
      </Space>
      {queues.map((q, i) => {
        const total = totals[i];
        return (
          <div key={q.key} style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ width: 132, minWidth: 132, display: 'flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: '50%',
                  background: statusColor(palette, q.status),
                  display: 'inline-block',
                  flex: '0 0 auto',
                }}
              />
              <Typography.Text size="small" ellipsis={{ showTooltip: true }}>
                {q.name}
              </Typography.Text>
            </div>
            <div
              style={{
                flex: 1,
                minWidth: 120,
                height: 16,
                borderRadius: 'var(--semi-border-radius-small)',
                background: 'var(--semi-color-fill-0)',
                display: 'flex',
                overflow: 'hidden',
              }}
            >
              {QUEUE_SEGMENTS.map((seg) => {
                const v = q[seg.key];
                if (!v) return null;
                return (
                  <div
                    key={seg.key}
                    title={`${seg.label}: ${v}`}
                    style={{ width: `${(v / max) * 100}%`, minWidth: 3, background: segColor[seg.key] }}
                  />
                );
              })}
            </div>
            <div style={{ width: 170, minWidth: 150, textAlign: 'right' }}>
              <Typography.Text size="small" strong>
                {total}
              </Typography.Text>
              <Typography.Text type="tertiary" size="small">
                {' '}
                · 最老 {formatAge(q.oldestAgeMinutes)}
              </Typography.Text>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function ComponentHealthItem(component: WorkflowEngineComponent, palette: ChartPalette) {
  const color = statusColor(palette, component.status);
  const abnormal = component.status !== 'healthy';
  return (
    <List.Item
      key={component.key}
      align="center"
      style={{ padding: '10px 4px' }}
      header={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: 208, minWidth: 0, overflow: 'hidden' }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: color, flex: '0 0 auto' }} />
          {renderComponentIcon(component, color)}
          <Tooltip content={component.description} position="top">
            <Typography.Text strong ellipsis={{ showTooltip: false }} style={{ flex: 1, minWidth: 0 }}>
              {component.name}
            </Typography.Text>
          </Tooltip>
        </div>
      }
      main={
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', rowGap: 2, minWidth: 0 }}>
          {component.metrics.map((m, index) => {
            const abnormalMetric = m.status === 'critical' || m.status === 'warning';
            const mColor =
              m.status === 'critical' ? palette.danger : m.status === 'warning' ? palette.warning : undefined;
            const mBg =
              m.status === 'critical'
                ? 'var(--semi-color-danger-light-default)'
                : 'var(--semi-color-warning-light-default)';
            return (
              <span key={`${m.label}-${m.value}`} style={{ display: 'inline-flex', alignItems: 'baseline' }}>
                {index > 0 && (
                  <span aria-hidden style={{ color: palette.text2, opacity: 0.5, margin: '0 10px' }}>
                    ·
                  </span>
                )}
                <Typography.Text type="tertiary" size="small">
                  {m.label}
                </Typography.Text>
                <Typography.Text
                  size="small"
                  strong
                  style={{
                    color: mColor,
                    marginLeft: 4,
                    ...(abnormalMetric
                      ? { padding: '0 6px', borderRadius: 'var(--semi-border-radius-small)', background: mBg }
                      : null),
                  }}
                >
                  {m.unit ? `${m.value}${m.unit}` : m.value}
                </Typography.Text>
              </span>
            );
          })}
        </div>
      }
      extra={abnormal ? statusTag(component.status) : undefined}
    />
  );
}

export function IssuesPanel({
  issues,
  components,
  onOpenInstanceDiagnostics,
}: Readonly<{
  issues: WorkflowEngineRuntimeIssue[];
  components: WorkflowEngineComponent[];
  onOpenInstanceDiagnostics?: (instanceId: number) => void;
}>) {
  if (issues.length === 0) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '14px 4px' }}>
        <CheckCircle2 size={16} color="var(--semi-color-success)" />
        <Typography.Text type="tertiary">未发现运行时问题，引擎各子系统运行正常。</Typography.Text>
      </div>
    );
  }
  const componentName = (key: string) => components.find((item) => item.key === key)?.name ?? key;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', maxHeight: 360, overflow: 'auto' }}>
      {issues.map((issue) => {
        const linkInstanceId = issue.instanceId ?? (issue.refType === 'instance' ? issue.refId : null);
        const canDeepLink = linkInstanceId != null && onOpenInstanceDiagnostics;
        return (
          <div
            key={issue.id}
            style={{
              display: 'flex',
              gap: 12,
              alignItems: 'flex-start',
              padding: '10px 4px',
              borderTop: '1px solid var(--semi-color-border)',
            }}
          >
            <div style={{ width: 60, flex: '0 0 auto' }}>{issueTag(issue.severity)}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Typography.Text strong ellipsis={{ showTooltip: true }} style={{ display: 'block' }}>
                {issue.title}
              </Typography.Text>
              <Typography.Text
                type="tertiary"
                size="small"
                ellipsis={{ showTooltip: true }}
                style={{ display: 'block' }}
              >
                {issue.description}
              </Typography.Text>
            </div>
            <div style={{ width: 170, flex: '0 0 auto', textAlign: 'right' }}>
              <Typography.Text type="tertiary" size="small" style={{ display: 'block' }}>
                {componentName(issue.component)}
              </Typography.Text>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
                <Typography.Text type="tertiary" size="small">
                  {issue.refType
                    ? `${REF_TYPE_LABEL[issue.refType]}${issue.refId != null ? ` #${issue.refId}` : ''}`
                    : ''}
                  {issue.ageMinutes != null ? ` · ${formatAge(issue.ageMinutes)}` : ''}
                </Typography.Text>
                {canDeepLink && (
                  <Button
                    theme="borderless"
                    size="small"
                    icon={<Stethoscope size={13} />}
                    onClick={() => onOpenInstanceDiagnostics?.(linkInstanceId as number)}
                  >
                    诊断
                  </Button>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** 「生成时间 · 更新于 Xs 前」标签：自滴答隔离在此小组件内，避免顶层每秒 setState 令整个诊断面板重渲染 */
export function FreshnessLabel({
  generatedAt,
  lastUpdated,
}: Readonly<{ generatedAt: string; lastUpdated: number | null }>) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (lastUpdated == null) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [lastUpdated]);
  let freshnessText = '';
  if (lastUpdated != null) {
    const sec = Math.max(0, Math.round((now - lastUpdated) / 1000));
    freshnessText = sec < 60 ? `${sec}s 前` : `${Math.floor(sec / 60)}m 前`;
  }
  return (
    <Typography.Text type="tertiary" size="small">
      · {generatedAt} 生成{freshnessText ? ` · 更新于 ${freshnessText}` : ''}
    </Typography.Text>
  );
}
