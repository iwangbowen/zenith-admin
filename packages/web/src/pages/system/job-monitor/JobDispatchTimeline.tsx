import { useMemo, useState } from 'react';
import { Empty, RadioGroup, Select, Typography } from '@douyinfe/semi-ui';
import { createLabelOptionsFromMap } from '@zenith/shared/core';
import { JOB_DISPATCH_STATUS_LABELS, type JobDispatchRun, type JobDispatchSchedule } from '@zenith/shared/platform';
import {
  CommonChart,
  chartOptions,
  datumText,
  makeCommonCartesianSpec,
  makeCommonTooltip,
  useChartPalette,
  type ChartDatum,
  type ICommonChartSpec,
} from '@/components/charts';
import DateTimeText from '@/components/DateTimeText';
import { useIsMobile } from '@/hooks/useMediaQuery';
import { formatDurationMs } from '@/utils/format';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import {
  buildDispatchTimeline,
  DISPATCH_LOOKBACK_MINUTES,
  type DispatchTimelineEvent,
} from './job-dispatch-timeline-model';

const FUTURE_RANGE_LABELS = { 10: '未来 10 分钟', 60: '未来 1 小时', 1440: '未来 24 小时' } as const;
const FUTURE_RANGE_OPTIONS = createLabelOptionsFromMap(FUTURE_RANGE_LABELS).map((option) => ({
  ...option,
  value: Number(option.value),
}));
type FutureRange = keyof typeof FUTURE_RANGE_LABELS;

const TIMELINE_LEGEND = [
  { status: 'success', label: '成功' },
  { status: 'failed', label: '失败 / 超时' },
  { status: 'running', label: '执行中' },
  { status: 'planned', label: '计划触发' },
  { status: 'pending', label: '其他状态' },
] as const;

function describeEvent(event: DispatchTimelineEvent, clock: Intl.DateTimeFormat) {
  return 'plan' in event
    ? `${clock.format(event.end)} · ${event.plan.title} · 计划触发`
    : `${clock.format(event.end)} · ${event.run.title} · ${JOB_DISPATCH_STATUS_LABELS[event.run.status]}`;
}

export default function JobDispatchTimeline({
  schedules,
  runs,
  asOfMs,
  timeZone,
  showPlans,
  grouped,
}: Readonly<{
  schedules: readonly JobDispatchSchedule[];
  runs: readonly JobDispatchRun[];
  asOfMs: number;
  timeZone: string;
  showPlans: boolean;
  grouped: boolean;
}>) {
  const [range, setRange] = useState<FutureRange>(10);
  const [selectedId, setSelectedId] = useState<string>();
  const palette = useChartPalette();
  const isMobile = useIsMobile();
  const futureMinutes = showPlans ? range : 0;
  const timeline = useMemo(
    () => buildDispatchTimeline({ schedules, runs, asOfMs, futureMinutes, grouped }),
    [schedules, runs, asOfMs, futureMinutes, grouped],
  );
  const clock = useMemo(
    () =>
      new Intl.DateTimeFormat('zh-CN', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        ...(futureMinutes === 1440 ? { month: 'numeric', day: 'numeric' } : {}),
      }),
    [timeZone, futureMinutes],
  );
  const selected = timeline.events.find((event) => event.id === selectedId);
  const spec = useMemo((): ICommonChartSpec => {
    const values = timeline.events.map((event) => {
      if ('plan' in event) {
        return {
          eventId: event.id,
          lane: event.lane,
          start: event.start,
          end: event.end,
          status: 'planned',
          title: event.plan.title,
          kind: '计划触发',
          time: `${clock.format(event.end)} 触发`,
          noteKey: 'Cron 表达式',
          note: event.plan.expression,
        };
      }
      const elapsed =
        event.run.elapsedMs ??
        (event.run.status === 'running' && event.run.startedAtMs !== null
          ? Math.max(0, asOfMs - event.run.startedAtMs)
          : null);
      return {
        eventId: event.id,
        lane: event.lane,
        start: event.start,
        end: event.end,
        status: event.run.status,
        title: event.run.title,
        kind: JOB_DISPATCH_STATUS_LABELS[event.run.status],
        time: `${clock.format(event.start)} – ${clock.format(event.end)}`,
        noteKey: '耗时',
        note: formatDurationMs(elapsed),
      };
    });
    const lanes = new Map(timeline.lanes.map((lane) => [lane.id, lane.title]));
    function fill(datum: ChartDatum) {
      const status = datumText(datum, 'status');
      if (status === 'success') return palette.success;
      if (status === 'failed' || status === 'timeout') return palette.danger;
      if (status === 'planned' || status === 'running') return palette.primary;
      return palette.text2;
    }
    // Use an endpoint marker when an interval would occupy only a few pixels.
    const minimumInterval = (timeline.to - timeline.from) * (isMobile ? 0.026 : 0.006);
    const spans = values.filter((event) => event.end - event.start >= minimumInterval);
    return {
      ...makeCommonCartesianSpec(palette),
      type: 'common',
      padding: { top: 22, right: 16, bottom: 8, left: 8 },
      data: [
        { id: 'intervals', values: spans },
        { id: 'events', values: values.filter((event) => event.end - event.start < minimumInterval) },
      ],
      axes: [
        {
          orient: 'left',
          type: 'band',
          domain: timeline.lanes.map((lane) => lane.id),
          trimPadding: false,
          label: {
            formatMethod: (value) => lanes.get(String(value)) ?? String(value),
            style: { maxLineWidth: isMobile ? 66 : 148 },
          },
        },
        {
          orient: 'bottom',
          type: 'linear',
          nice: false,
          min: timeline.from,
          max: timeline.to,
          tick: { tickCount: isMobile ? 3 : 6 },
          label: { formatMethod: (value) => clock.format(Number(value)) },
          grid: { visible: true, style: { stroke: palette.grid } },
        },
      ],
      series: [
        {
          id: 'execution',
          type: 'rangeColumn',
          direction: 'horizontal',
          dataId: 'intervals',
          animation: false,
          xField: ['start', 'end'],
          yField: 'lane',
          minField: 'start',
          maxField: 'end',
          barWidth: 12,
          bar: { style: { fill, cornerRadius: 3, cursor: 'pointer' } },
        },
        {
          id: 'trigger',
          type: 'scatter',
          dataId: 'events',
          xField: 'end',
          yField: 'lane',
          animation: false,
          point: {
            style: {
              fill: (datum: ChartDatum) => (datumText(datum, 'status') === 'planned' ? palette.bg1 : fill(datum)),
              stroke: fill,
              lineWidth: 2,
              size: 8,
              cursor: 'pointer',
              shape: (datum: ChartDatum) => (datumText(datum, 'status') === 'planned' ? 'diamond' : 'circle'),
            },
          },
        },
      ],
      markLine: {
        x: asOfMs,
        relativeSeriesId: 'execution',
        endSymbol: { visible: false },
        line: { style: { stroke: palette.primary } },
        label: { visible: true, text: '现在', style: { fill: palette.primary } },
      },
      tooltip: {
        ...makeCommonTooltip(palette),
        trigger: 'hover',
        activeType: 'mark',
        mark: {
          title: { value: (datum?: ChartDatum) => datumText(datum, 'title') },
          content: [
            { key: '状态', value: (datum?: ChartDatum) => datumText(datum, 'kind') },
            { key: '时间', value: (datum?: ChartDatum) => datumText(datum, 'time') },
            {
              key: (datum?: ChartDatum) => datumText(datum, 'noteKey'),
              value: (datum?: ChartDatum) => datumText(datum, 'note'),
            },
          ],
        },
      },
    };
  }, [timeline, clock, palette, isMobile, asOfMs]);

  return (
    <section aria-label="调度时间轴" className="job-dispatch-visual">
      <div className="job-dispatch-timeline__toolbar">
        <Typography.Text size="small" type="tertiary">
          过去 {DISPATCH_LOOKBACK_MINUTES} 分钟
        </Typography.Text>
        {showPlans && (
          <RadioGroup
            aria-label="计划时间范围"
            type="button"
            buttonSize="small"
            options={FUTURE_RANGE_OPTIONS}
            value={range}
            onChange={(event) => setRange(event.target.value as FutureRange)}
          />
        )}
        <div className="job-dispatch-timeline__legend" aria-label="时间轴图例">
          {TIMELINE_LEGEND.filter((item) => showPlans || item.status !== 'planned').map((item) => (
            <span key={item.status} className="job-dispatch-legend" data-status={item.status}>
              <i aria-hidden="true" />
              {item.label}
            </span>
          ))}
        </div>
      </div>
      {timeline.events.length ? (
        <>
          <div className="job-dispatch-timeline__chart">
            <CommonChart
              {...spec}
              height={Math.max(220, timeline.lanes.length * 34 + 75)}
              options={chartOptions}
              onClick={(event) => {
                const key = datumText(event.datum, 'eventId');
                if (key) setSelectedId(key);
              }}
            />
          </div>
          <Select
            aria-label="查看时间轴事件"
            size="small"
            placeholder="选择运行记录或计划触发"
            value={selected?.id}
            showClear
            optionList={timeline.events.map((event) => ({ value: event.id, label: describeEvent(event, clock) }))}
            onChange={(value) => setSelectedId(typeof value === 'string' ? value : undefined)}
          />
        </>
      ) : (
        <Empty description="所选时间范围内暂无运行或计划触发" />
      )}
      {timeline.outsidePlans > 0 && (
        <Typography.Text size="small" type="tertiary">
          {timeline.outsidePlans} 项计划超出当前时窗
        </Typography.Text>
      )}
      {selected && (
        <section aria-label="时间轴事件明细" className="job-dispatch-visual__detail">
          {'plan' in selected ? (
            <>
              <Typography.Text strong>{selected.plan.title}</Typography.Text>
              <span>
                计划触发 · <DateTimeText value={selected.plan.nextAt} mode="absolute" />
              </span>
              <Typography.Text code>{selected.plan.expression}</Typography.Text>
            </>
          ) : (
            <>
              <Typography.Text strong>
                {selected.run.title} · {JOB_DISPATCH_STATUS_LABELS[selected.run.status]}
              </Typography.Text>
              <span>
                开始 · <DateTimeText value={selected.run.startedAt} mode="absolute" /> · 耗时{' '}
                {formatDurationMs(
                  selected.run.elapsedMs ??
                    (selected.run.status === 'running' && selected.run.startedAtMs !== null
                      ? Math.max(0, asOfMs - selected.run.startedAtMs)
                      : null),
                )}
              </span>
              <span>执行节点 · {selected.run.nodeId ?? EMPTY_PLACEHOLDER}</span>
              {selected.run.errorMessage && (
                <Typography.Text type="danger">{selected.run.errorMessage}</Typography.Text>
              )}
            </>
          )}
        </section>
      )}
    </section>
  );
}
