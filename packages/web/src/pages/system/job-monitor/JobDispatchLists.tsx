import { useListKeyword } from '@/lib/page-search';
import { useState, type ReactNode } from 'react';
import { Button, Empty, RadioGroup, Space, Tag, Typography } from '@douyinfe/semi-ui';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { AdminNavLink } from '@/layouts/admin/navigation';
import { createLabelOptionsFromMap } from '@zenith/shared/core';
import {
  JOB_DISPATCH_SOURCE_LABELS,
  JOB_DISPATCH_STATUS_LABELS,
  type JobDispatchRun,
  type JobDispatchSchedule,
  type JobDispatchSnapshot,
  type JobSourceBreakdown,
  type JobWorkerNode,
} from '@zenith/shared/platform';
import DateTimeText from '@/components/DateTimeText';
import { KeywordInput } from '@/components/search-filters';
import { formatDurationMs } from '@/utils/format';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import { countDispatchFailures, dispatchScheduleId, resultFor } from './job-dispatch-model';

type RecordField = readonly [label: string, value: ReactNode];

function DispatchRow({
  title,
  secondary,
  status,
  fields,
  details,
}: Readonly<{
  title: string;
  secondary?: string;
  status?: ReactNode;
  fields: readonly RecordField[];
  details?: ReactNode;
}>) {
  const content = (
    <>
      <span className="job-dispatch-record__identity">
        <span className="job-dispatch-record__heading">
          {details && <ChevronRight size={14} aria-hidden="true" />}
          <strong>{title}</strong>
          {status}
        </span>
        {secondary && <span className="job-dispatch-record__secondary">{secondary}</span>}
      </span>
      <span className="job-dispatch-record__fields">
        {fields.map(([label, value]) => (
          <span key={label} className="job-dispatch-record__field">
            <span className="job-dispatch-record__label">{label}</span>
            <span>{value}</span>
          </span>
        ))}
      </span>
    </>
  );
  return (
    <li className="job-dispatch-record">
      {details ? (
        <details>
          <summary className="job-dispatch-record__body">{content}</summary>
          {details}
        </details>
      ) : (
        <div className="job-dispatch-record__body">{content}</div>
      )}
    </li>
  );
}

function DispatchRecords({
  rows,
  empty,
  label,
}: Readonly<{ rows: readonly ReactNode[]; empty: string; label: string }>) {
  return rows.length > 0 ? (
    <ul aria-label={label} className="job-dispatch-records">
      {rows}
    </ul>
  ) : (
    <Empty description={empty} />
  );
}

function RunStatus({ status }: Readonly<{ status: JobDispatchRun['status'] }>) {
  const color =
    resultFor(status) === 'failure' ? 'red' : status === 'running' ? 'blue' : status === 'success' ? 'green' : 'grey';
  return (
    <Tag color={color} size="small">
      {JOB_DISPATCH_STATUS_LABELS[status]}
    </Tag>
  );
}

export function JobDispatchPlanList({
  title,
  schedules,
  runsBySchedule,
  onBack,
}: Readonly<{
  title: string;
  schedules: readonly JobDispatchSchedule[];
  runsBySchedule: ReadonlyMap<string, readonly JobDispatchRun[]>;
  onBack: () => void;
}>) {
  const [keyword, setKeyword] = useListKeyword('targets');
  const term = keyword.trim().toLowerCase();
  const rows = schedules.filter(
    (plan) => !term || plan.title.toLowerCase().includes(term) || plan.expression.toLowerCase().includes(term),
  );

  return (
    <>
      <div className="job-dispatch-list__toolbar">
        <Space wrap spacing={8}>
          <Button icon={<ArrowLeft size={14} />} size="small" theme="borderless" onClick={onBack}>
            返回分组
          </Button>
          <Typography.Text strong>{title}</Typography.Text>
          <Typography.Text size="small" type="tertiary">
            {rows.length} 项
          </Typography.Text>
        </Space>
        <KeywordInput
          aria-label="搜索任务或 Cron"
          placeholder="搜索任务或 Cron"
          value={keyword}
          onChange={setKeyword}
        />
      </div>
      <DispatchRecords
        label="定时任务"
        empty={term ? '没有匹配的计划' : '该频率暂无计划'}
        rows={rows.map((plan) => {
          const key = dispatchScheduleId(plan.source, plan.key);
          const runs = runsBySchedule.get(key);
          const failures = countDispatchFailures(runs);
          return (
            <DispatchRow
              key={key}
              title={plan.title}
              fields={[
                ['下次触发', plan.enabled ? <DateTimeText value={plan.nextAt} mode="absolute" /> : '已停用'],
                ['近期异常', <Typography.Text type={failures > 0 ? 'danger' : 'tertiary'}>{failures}</Typography.Text>],
              ]}
              details={
                <div className="job-dispatch-plan__details">
                  <Space wrap spacing={8}>
                    <Typography.Text size="small" type="tertiary">
                      {JOB_DISPATCH_SOURCE_LABELS[plan.source]}
                    </Typography.Text>
                    <Typography.Text size="small" code>
                      {plan.expression}
                    </Typography.Text>
                  </Space>
                  <Typography.Text strong size="small">
                    近期运行记录
                  </Typography.Text>
                  {runs?.length ? (
                    <ul className="job-dispatch-plan__runs">
                      {runs.map((run) => (
                        <li key={run.key}>
                          <DateTimeText value={run.observedAt} mode="absolute" />
                          <RunStatus status={run.status} />
                          <Typography.Text size="small" type="tertiary">
                            {formatDurationMs(run.elapsedMs)}
                          </Typography.Text>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <Typography.Text size="small" type="tertiary">
                      暂无近期运行
                    </Typography.Text>
                  )}
                </div>
              }
            />
          );
        })}
      />
    </>
  );
}

const RUN_VIEW_LABELS = { attention: '需关注', all: '全部', success: '成功' } as const;
const RUN_VIEW_OPTIONS = createLabelOptionsFromMap(RUN_VIEW_LABELS);
type RunView = keyof typeof RUN_VIEW_LABELS;

export function JobDispatchRunList({
  runs,
  initialView = 'attention',
}: Readonly<{ runs: readonly JobDispatchRun[]; initialView?: RunView }>) {
  const [view, setView] = useState<RunView>(initialView);
  const rows = runs.filter(
    (run) =>
      view === 'all' ||
      (view === 'success' ? run.status === 'success' : run.status === 'running' || resultFor(run.status) === 'failure'),
  );

  return (
    <>
      <div className="job-dispatch-list__toolbar">
        <RadioGroup
          aria-label="运行记录筛选"
          type="button"
          value={view}
          options={RUN_VIEW_OPTIONS}
          onChange={(event) => setView(event.target.value as RunView)}
        />
        <Typography.Text size="small" type="tertiary">
          {rows.length} 条
        </Typography.Text>
      </div>
      <DispatchRecords
        label="运行记录"
        empty={view === 'attention' ? '暂无失败、超时或执行中的记录' : '暂无运行记录'}
        rows={rows.map((run) => (
          <DispatchRow
            key={run.key}
            title={run.title}
            secondary={run.key}
            status={<RunStatus status={run.status} />}
            fields={[
              ['状态时间', <DateTimeText value={run.observedAt} mode="absolute" />],
              ['耗时', formatDurationMs(run.elapsedMs)],
              ['执行节点', run.nodeId ?? EMPTY_PLACEHOLDER],
            ]}
          />
        ))}
      />
    </>
  );
}

export function JobDispatchWorkerList({ workers }: Readonly<{ workers: readonly JobWorkerNode[] }>) {
  const [keyword, setKeyword] = useListKeyword('dispatches');
  const term = keyword.trim().toLowerCase();
  const rows = workers.filter(
    (worker) =>
      !term || [worker.hostname, worker.nodeId, String(worker.pid)].some((value) => value.toLowerCase().includes(term)),
  );
  return (
    <>
      {workers.length > 1 && (
        <div className="job-dispatch-list__toolbar">
          <KeywordInput
            aria-label="搜索 Worker"
            placeholder="搜索主机、节点或 PID"
            value={keyword}
            onChange={setKeyword}
          />
          <Typography.Text size="small" type="tertiary">
            {rows.length} 个节点
          </Typography.Text>
        </div>
      )}
      <DispatchRecords
        label="Worker 节点"
        empty={term ? '没有匹配的 Worker 节点' : '暂无 Worker 节点'}
        rows={rows.map((worker) => (
          <DispatchRow
            key={worker.nodeId}
            title={worker.hostname}
            secondary={worker.nodeId}
            status={
              <Tag color={worker.stale ? 'grey' : 'green'} size="small">
                {worker.stale ? '心跳失联' : '在线'}
              </Tag>
            }
            fields={[
              ['PID', worker.pid],
              ['运行中', worker.runningJobCount],
              ['最近心跳', <DateTimeText value={worker.lastHeartbeatAt} mode="absolute" />],
            ]}
          />
        ))}
      />
    </>
  );
}

export function JobDispatchQueueList({ queues }: Readonly<{ queues: JobDispatchSnapshot['queues'] }>) {
  return (
    <DispatchRecords
      label="系统调度队列"
      empty={queues.available ? '暂无系统调度队列' : (queues.reason ?? '队列探测不可用')}
      rows={(queues.available ? (queues.data ?? []) : []).map((queue) => (
        <DispatchRow
          key={queue.name}
          title={queue.title}
          secondary={queue.name === queue.title ? undefined : queue.name}
          fields={[
            ['排队', queue.queued],
            ['执行中', queue.active],
            ['延后', queue.deferred],
            ['重试', queue.retry],
            ['失败', queue.failed],
          ]}
        />
      ))}
    />
  );
}

export function JobDispatchAppointmentList({
  appointments,
  unavailable,
}: Readonly<{ appointments: readonly JobSourceBreakdown[]; unavailable?: string }>) {
  return (
    <DispatchRecords
      label="业务预约"
      empty={unavailable || '暂无业务预约'}
      rows={appointments.map((item) => (
        <DispatchRow
          key={item.key}
          title={item.label}
          fields={[
            ['已到期待派发', item.pending],
            ['超期', item.stuck],
            ...(item.drillDown
              ? [['关联页面', <AdminNavLink to={item.drillDown.path}>{item.drillDown.label}</AdminNavLink>] as const]
              : []),
          ]}
        />
      ))}
    />
  );
}
