import { useListKeyword } from '@/lib/page-search';
import { useState } from 'react';
import { Button, Empty, Space, Typography } from '@douyinfe/semi-ui';
import { ArrowLeft } from 'lucide-react';
import type { JobDispatchRun, JobWorkerNode } from '@zenith/shared/platform';
import { KeywordInput } from '@/components/search-filters';
import { JobDispatchRunList, JobDispatchWorkerList } from './JobDispatchLists';

export default function JobDispatchWorkerMatrix({
  workers,
  runs,
}: Readonly<{
  workers: readonly JobWorkerNode[];
  runs: readonly JobDispatchRun[];
}>) {
  const [keyword, setKeyword] = useListKeyword('workers');
  const [showStale, setShowStale] = useState(false);
  const [selectedId, setSelectedId] = useState<string>();
  const term = keyword.trim().toLowerCase();
  const matches = workers.filter(
    (worker) =>
      !term || [worker.hostname, worker.nodeId, String(worker.pid)].some((value) => value.toLowerCase().includes(term)),
  );
  const online = matches.filter((worker) => !worker.stale);
  const stale = matches.filter((worker) => worker.stale);
  const expanded = showStale || term.length > 0;
  const selected = workers.find((worker) => worker.nodeId === selectedId);

  if (selectedId !== undefined) {
    return (
      <section aria-label="Worker 明细" className="job-dispatch-visual">
        <Space wrap spacing={8}>
          <Button
            icon={<ArrowLeft size={14} />}
            size="small"
            theme="borderless"
            onClick={() => setSelectedId(undefined)}
          >
            返回状态矩阵
          </Button>
          {selected && <Typography.Text strong>{selected.hostname}</Typography.Text>}
        </Space>
        {selected ? (
          <>
            <JobDispatchWorkerList workers={[selected]} />
            <Typography.Text strong>节点运行记录</Typography.Text>
            <JobDispatchRunList runs={runs.filter((run) => run.nodeId === selectedId)} initialView="all" />
          </>
        ) : (
          <Empty description="该节点已离开当前快照" />
        )}
      </section>
    );
  }

  function tiles(nodes: readonly JobWorkerNode[], label: string) {
    return (
      <ul className="job-dispatch-worker-grid" aria-label={label}>
        {nodes.map((worker) => (
          <li key={worker.nodeId}>
            <button
              type="button"
              className="job-dispatch-worker-tile"
              data-state={worker.stale ? 'stale' : worker.runningJobCount > 0 ? 'busy' : 'idle'}
              onClick={(event) => {
                event.currentTarget.closest('[data-scroll-container]')?.scrollTo(0, 0);
                setSelectedId(worker.nodeId);
              }}
            >
              <strong>{worker.hostname}</strong>
              <span>PID {worker.pid}</span>
              <span>
                {worker.stale
                  ? '心跳失联'
                  : worker.runningJobCount > 0
                    ? `运行中 ${worker.runningJobCount} 条`
                    : '空闲'}
              </span>
            </button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section aria-label="Worker 状态矩阵" className="job-dispatch-visual">
      {workers.length > 1 && (
        <div className="job-dispatch-list__toolbar">
          <KeywordInput
            aria-label="搜索 Worker"
            placeholder="搜索主机、节点或 PID"
            value={keyword}
            onChange={setKeyword}
          />
          <Typography.Text size="small" type="tertiary">
            在线 {online.length} · 失联 {stale.length}
          </Typography.Text>
        </div>
      )}
      {matches.length === 0 ? (
        <Empty description={term ? '没有匹配的 Worker 节点' : '暂无 Worker 节点'} />
      ) : (
        <>
          {online.length > 0 && tiles(online, '在线 Worker')}
          {stale.length > 0 && (
            <>
              <Button
                size="small"
                aria-expanded={expanded}
                onClick={() => setShowStale((value) => !value)}
                disabled={term.length > 0}
              >
                {expanded ? '收起' : '查看'}失联节点（{stale.length}）
              </Button>
              {expanded && tiles(stale, '失联 Worker')}
            </>
          )}
        </>
      )}
    </section>
  );
}
