import {
  MONITOR_HISTORY_RANGE_CONFIG,
  type JobDispatchRun,
  type JobDispatchSnapshot,
  type JobMonitorOverview,
  type JobMonitorTrend,
  type JobMonitorTrendRange,
  type JobSourceKey,
  type JobSourceSummary,
  type JobStuckItem,
} from '@zenith/shared/platform';
import { mockDateTime, mockDateTimeOffset } from '@/mocks/utils/date';
import { sumJobMonitorCounts } from '@zenith/shared/platform';
import { mockDirectorySyncRuns } from './directory-sync';
import { mockBackups } from './db-admin-backups';
import { isDirectorySyncRunStuck, isDbBackupStuck } from '@/utils/stuck-jobs';
import { parseDateTimeParam } from '@/utils/date';

const demoDispatchStart = Date.now();

export function createDemoJobDispatchSnapshot(): JobDispatchSnapshot {
  const asOfMs = Date.now();
  const { queues, workers } = createDemoJobMonitorOverview();
  const schedules = [
    { key: 'expired-session-cleanup', title: '过期会话清理', source: 'system', expression: '* * * * *', minutes: 1 },
    {
      key: 'entity-watch-outbox-scan',
      title: '对象关注通知补投',
      source: 'system',
      expression: '* * * * *',
      minutes: 1,
    },
    { key: 'system-heartbeat-sample', title: '系统心跳采样', source: 'system', expression: '*/5 * * * *', minutes: 5 },
    { key: '18', title: '日报汇总', source: 'cron', expression: '*/2 * * * *', minutes: 2 },
    {
      key: 'cms-scheduled-publish',
      title: 'CMS 定时发布扫描',
      source: 'business',
      expression: '* * * * *',
      minutes: 1,
    },
  ] as const;
  const titles = [
    ...schedules.map((plan) => ({
      title: plan.title,
      source: plan.source,
      prefix: plan.source === 'cron' ? 'cron' : 'sys',
      scheduleKey: plan.key,
    })),
    { title: '数据导出', source: 'async', prefix: 'async', scheduleKey: null },
    { title: '流程作业执行', source: 'queue', prefix: 'sys', scheduleKey: null },
  ] as const;
  const batch = Math.floor((asOfMs - demoDispatchStart) / 4500);
  return {
    asOfMs,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    workers,
    queues: {
      ...queues,
      data: queues.data?.map((queue) => ({ ...queue, retry: queue.name === 'workflow-jobs' ? 2 : 0 })) ?? null,
    },
    schedules: schedules.map(({ minutes, ...plan }) => {
      const interval = minutes * 60_000;
      const nextAtMs = (Math.floor(asOfMs / interval) + 1) * interval;
      return {
        ...plan,
        frequency: { unit: 'minute', interval: minutes },
        enabled: true,
        nextAtMs,
        nextAt: mockDateTime(nextAtMs),
      };
    }),
    runs: [
      ...Array.from({ length: 8 }, (_, offset): JobDispatchRun => {
        const sequence = batch + 8 - offset;
        const entry = titles[sequence % titles.length];
        const startedAtMs = demoDispatchStart + (sequence - 8) * 4500;
        const running = asOfMs - startedAtMs < 5500;
        const elapsedMs = running ? null : 5500;
        const observedAtMs = running ? startedAtMs : startedAtMs + 5500;
        const timedOut = !running && sequence % 5 === 0;
        return {
          key: `${entry.prefix}:${sequence}`,
          title: entry.title,
          source: entry.source,
          scheduleKey: entry.scheduleKey,
          queueName: entry.source === 'queue' ? 'workflow-jobs' : null,
          status: running ? 'running' : timedOut ? 'timeout' : 'success',
          errorMessage: timedOut ? '演示作业超过执行时限' : null,
          nodeId: entry.source === 'async' ? null : 'demo-worker-1',
          observedAtMs,
          observedAt: mockDateTime(observedAtMs),
          startedAtMs,
          startedAt: mockDateTime(startedAtMs),
          elapsedMs,
          attempt: 0,
        };
      }),
      {
        key: 'sys:pending-demo',
        title: '流程作业执行',
        source: 'queue',
        scheduleKey: null,
        queueName: 'workflow-jobs',
        status: 'pending',
        nodeId: null,
        observedAtMs: asOfMs - 1500,
        observedAt: mockDateTime(asOfMs - 1500),
        startedAtMs: null,
        startedAt: null,
        elapsedMs: null,
        errorMessage: null,
        attempt: 0,
      } satisfies JobDispatchRun,
    ].sort((a, b) => b.observedAtMs - a.observedAtMs),
  };
}

const ageSec = (value: string | null) =>
  Math.max(0, Math.floor((Date.now() - (parseDateTimeParam(value)?.getTime() ?? Date.now())) / 1000));

function source(
  summary: Pick<JobSourceSummary, 'key' | 'title' | 'module' | 'drillDown'> & Partial<JobSourceSummary>,
): JobSourceSummary {
  return {
    health: 'ok',
    reason: null,
    category: 'runtime',
    counts: { pending: 0, running: 0, stuck: 0, dead: null, failed24h: 0, succeeded24h: 0 },
    oldestPendingAgeSec: null,
    failureRate24h: null,
    issues: [],
    supportsStuckList: true,
    ...summary,
  };
}

const BUSINESS_SOURCE_DEMOS: JobSourceSummary[] = [
  source({
    key: 'report-delivery',
    title: '报表投递',
    category: 'business',
    module: 'report',
    health: 'critical',
    counts: { pending: 2, running: 1, stuck: 1, dead: null, failed24h: 1, succeeded24h: 12 },
    issues: [{ level: 'critical', message: '1 条投递记录与任务中心状态不一致' }],
    drillDown: { path: '/report/subscriptions?tab=runs&status=failed', label: '前往处理' },
  }),
  source({
    key: 'report-dq',
    title: '报表数据质量',
    category: 'business',
    module: 'report',
    health: 'critical',
    counts: { pending: 0, running: 1, stuck: 1, dead: null, failed24h: 2, succeeded24h: 18 },
    issues: [{ level: 'critical', message: '1 条质量检测记录关联的任务已结束' }],
    drillDown: { path: '/report/quality?tab=runs&status=failed', label: '前往处理' },
  }),
  source({
    key: 'payment-recon',
    title: '支付对账',
    category: 'business',
    module: 'payment',
    health: 'critical',
    counts: { pending: 1, running: 2, stuck: 1, dead: null, failed24h: 1, succeeded24h: 6 },
    issues: [
      { level: 'critical', message: '1 条对账记录超过执行时限' },
      { level: 'warn', message: '存在失败对账期间' },
    ],
    drillDown: { path: '/payment/recon', label: '前往处理' },
  }),
  source({
    key: 'deploy-run',
    title: '应用部署',
    category: 'business',
    module: 'ops',
    health: 'critical',
    counts: { pending: 0, running: 1, stuck: 1, dead: null, failed24h: 1, succeeded24h: 3 },
    issues: [{ level: 'critical', message: '1 条部署记录或主机执行未被关联任务推进' }],
    drillDown: { path: '/system/deploy?tab=records&status=running', label: '前往处理' },
  }),
  source({
    key: 'broadcast',
    title: '运营群发',
    category: 'business',
    module: 'messaging',
    health: 'critical',
    counts: { pending: 0, running: 1, stuck: 1, dead: null, failed24h: 0, succeeded24h: 4 },
    issues: [{ level: 'critical', message: '群发任务已结束，但仍有收件人未入队' }],
    drillDown: { path: '/system/broadcasts?status=sending', label: '前往处理' },
  }),
  source({
    key: 'cms-pipeline',
    title: 'CMS 构建发布',
    category: 'business',
    module: 'cms',
    health: 'critical',
    counts: { pending: 2, running: 1, stuck: 2, dead: null, failed24h: 1, succeeded24h: 15 },
    issues: [{ level: 'critical', message: 'CMS 构建和媒体处理存在未被任务推进的记录' }],
    breakdown: [
      {
        key: 'deployment',
        label: '站点构建',
        pending: 0,
        running: 1,
        stuck: 1,
        failed24h: 0,
        drillDown: { path: '/cms/publishing', label: '前往处理' },
      },
      {
        key: 'delivery',
        label: '交付与缓存刷新',
        pending: 1,
        running: 0,
        stuck: 0,
        failed24h: 1,
        drillDown: { path: '/cms/publishing', label: '前往处理' },
      },
      {
        key: 'media-processing',
        label: '媒体处理',
        pending: 1,
        running: 0,
        stuck: 1,
        failed24h: 0,
        drillDown: { path: '/cms/media', label: '前往处理' },
      },
    ],
    drillDown: { path: '/cms/publishing', label: '前往处理' },
  }),
];

export function createDemoStuckJobs(key: JobSourceKey): JobStuckItem[] {
  if (key === 'scheduled-dispatch')
    return ['chat-message', 'channel-message'].map((kind, index) => ({
      source: key,
      refId: `${kind}:demo-${index + 1}`,
      title: index === 0 ? '聊天定时消息示例' : '渠道定时消息示例',
      status: 'scheduled',
      startedAt: null,
      lastSeenAt: mockDateTimeOffset(-600_000),
      ageSec: 600,
      nodeId: null,
      detail: '已到期超过 3 分钟仍未被扫描处理',
      drillDown: { path: index === 0 ? '/chat' : '/system/channels', label: '前往处理' },
    }));
  const business = BUSINESS_SOURCE_DEMOS.find((item) => item.key === key);
  if (business)
    return Array.from({ length: business.counts.stuck }, (_, index) => ({
      source: key,
      refId: `${key}-${index + 1}`,
      title: `${business.title} · ${key === 'cms-pipeline' ? (index === 0 ? '站点构建' : '媒体处理') : '异常执行记录'}`,
      status: key === 'broadcast' ? 'sending' : key === 'cms-pipeline' && index === 0 ? 'building' : 'running',
      startedAt: mockDateTimeOffset(-3 * 3600_000),
      lastSeenAt: mockDateTimeOffset(-90 * 60_000),
      ageSec: 3 * 3600,
      nodeId: 'demo-worker-2',
      detail: '业务记录仍在进行态，关联任务已终态或超过执行时限',
      drillDown: business.drillDown,
    }));
  if (key === 'directory-sync')
    return mockDirectorySyncRuns
      .filter((run) => isDirectorySyncRunStuck(run))
      .map((run) => ({
        source: key,
        refId: String(run.id),
        title: run.sourceName ?? '目录同步',
        status: run.status,
        startedAt: run.startedAt,
        lastSeenAt: run.startedAt,
        ageSec: ageSec(run.startedAt),
        nodeId: null,
        detail: run.errorMessage,
        drillDown: { path: '/system/directory-sync/logs?status=running', label: '前往处理' },
      }));
  if (key === 'db-backup')
    return mockBackups
      .filter((run) => isDbBackupStuck(run))
      .map((run) => ({
        source: key,
        refId: String(run.id),
        title: run.name,
        status: run.status,
        startedAt: run.startedAt,
        lastSeenAt: run.updatedAt,
        ageSec: ageSec(run.startedAt ?? run.createdAt),
        nodeId: null,
        detail: run.errorMessage,
        drillDown: { path: `/system/db-admin?tab=backups&status=${run.status}`, label: '前往处理' },
      }));
  if (key === 'notification-outbox')
    return [
      {
        source: key,
        refId: 'outbox-91',
        title: '审批提醒派发',
        status: 'claimed',
        startedAt: mockDateTimeOffset(-600000),
        lastSeenAt: mockDateTimeOffset(-600000),
        ageSec: 600,
        nodeId: 'demo-worker-2',
        detail: '领取后超过两倍回收窗口仍未完成',
        drillDown: null,
      },
    ];
  return key === 'async-task'
    ? [
        {
          source: key,
          refId: '731',
          title: '历史数据导入',
          status: 'running',
          startedAt: mockDateTimeOffset(-1200000),
          lastSeenAt: mockDateTimeOffset(-900000),
          ageSec: 1200,
          nodeId: 'demo-worker-2',
          detail: '超过心跳回收窗口，等待任务中心回收',
          drillDown: { path: '/system/task-center?tab=tasks&status=running&taskId=731', label: '前往处理' },
        },
      ]
    : [];
}

export function createDemoJobMonitorOverview(): JobMonitorOverview {
  const sources = [
    source({
      key: 'scheduler-queue',
      title: '系统调度队列',
      module: 'platform',
      counts: { pending: 12, running: 2, stuck: 0, dead: 0, failed24h: 1, succeeded24h: 99 },
      oldestPendingAgeSec: 120,
      failureRate24h: 0.01,
      drillDown: { path: '/system/scheduler?tab=runs&status=running', label: '前往处理' },
    }),
    source({
      key: 'async-task',
      title: '异步任务',
      module: 'platform',
      health: 'critical',
      counts: { pending: 4, running: 3, stuck: 1, dead: null, failed24h: 3, succeeded24h: 57 },
      oldestPendingAgeSec: 80,
      failureRate24h: 0.05,
      issues: [{ level: 'critical', message: '1 个运行中任务超过心跳回收窗口仍未推进' }],
      drillDown: { path: '/system/task-center?tab=tasks&status=failed', label: '前往处理' },
    }),
    source({
      key: 'export-job',
      title: '导出作业',
      module: 'platform',
      counts: { pending: 2, running: 1, stuck: 0, dead: null, failed24h: 0, succeeded24h: 18 },
      oldestPendingAgeSec: 30,
      failureRate24h: 0,
      drillDown: { path: '/system/export-jobs?status=failed', label: '前往处理' },
    }),
    source({
      key: 'cron-job',
      title: '定时任务',
      module: 'platform',
      counts: { pending: 0, running: 1, stuck: 0, dead: null, failed24h: 0, succeeded24h: 120 },
      failureRate24h: 0,
      drillDown: { path: '/system/cron-jobs?tab=dashboard', label: '前往处理' },
    }),
    source({
      key: 'workflow-job',
      title: '流程作业',
      module: 'workflow',
      health: 'warn',
      counts: { pending: 3, running: 2, stuck: 0, dead: 2, failed24h: 4, succeeded24h: 196 },
      oldestPendingAgeSec: 200,
      failureRate24h: 0.02,
      issues: [{ level: 'warn', message: '存在 2 个死信作业，请前往流程监控处理' }],
      drillDown: { path: '/workflow/monitor?tab=jobs&status=dead', label: '前往处理' },
    }),
    source({
      key: 'domain-event-consumer',
      title: '领域事件消费者',
      category: 'delivery',
      module: 'platform',
      health: 'warn',
      counts: { pending: 2, running: 1, stuck: 1, dead: 1, failed24h: 1, succeeded24h: 320 },
      oldestPendingAgeSec: 420,
      issues: [{ level: 'warn', message: '存在 1 个死信消费者和 1 个超时待处理消费者' }],
      drillDown: { path: '/workflow/monitor?tab=engine', label: '前往处理' },
    }),
    source({
      key: 'notification-outbox',
      title: '通知派发 Outbox',
      category: 'delivery',
      module: 'messaging',
      health: 'unavailable',
      reason: '通知派发探测超时',
      drillDown: null,
    }),
    source({
      key: 'webhook-delivery',
      title: 'Webhook 投递',
      category: 'delivery',
      module: 'open-platform',
      counts: { pending: 2, running: 0, stuck: 0, dead: null, failed24h: 1, succeeded24h: 19 },
      oldestPendingAgeSec: 45,
      failureRate24h: 0.05,
      supportsStuckList: false,
      drillDown: { path: '/open-platform/webhooks', label: '前往处理' },
    }),
    source({
      key: 'directory-sync',
      title: '目录同步',
      module: 'identity',
      drillDown: { path: '/system/directory-sync/logs?status=running', label: '前往处理' },
    }),
    source({
      key: 'db-backup',
      title: '数据库备份',
      module: 'ops',
      drillDown: { path: '/system/db-admin?tab=backups', label: '前往处理' },
    }),
    source({
      key: 'entity-watch-delivery',
      title: '对象关注通知',
      category: 'delivery',
      module: 'platform',
      drillDown: null,
    }),
    source({
      key: 'cms-telemetry-outbox',
      title: 'CMS 转化事件投递',
      category: 'delivery',
      module: 'cms',
      drillDown: null,
    }),
    source({
      key: 'payment-event-outbox',
      title: '支付事件消费者',
      category: 'delivery',
      module: 'payment',
      drillDown: { path: '/payment/events?status=dead', label: '前往处理' },
    }),
    source({ key: 'drive-rendition', title: '网盘渲染', category: 'delivery', module: 'drive', drillDown: null }),
    source({
      key: 'scheduled-dispatch',
      title: '到期调度扫描',
      category: 'schedule',
      module: 'platform',
      health: 'warn',
      counts: { pending: 6, running: 0, stuck: 2, dead: null, failed24h: 0, succeeded24h: 0 },
      oldestPendingAgeSec: 600,
      issues: [{ level: 'warn', message: '2 条调度已超期 3 分钟仍未处理' }],
      drillDown: null,
      breakdown: [
        ['chat-message', '聊天定时消息', '/chat'],
        ['channel-message', '渠道定时消息', '/system/channels'],
        ['cms-content', 'CMS 定时发布', '/cms/contents'],
        ['cms-release', 'CMS 定时上线版本', '/cms/publishing'],
        ['cms-distribution', 'CMS 分发规则', '/cms/distribution'],
        ['mp-broadcast', '公众号定时群发', '/mp/broadcasts'],
        ['workflow-schedule', '流程定时触发', '/workflow/schedules'],
        ['iot-schedule', 'IoT 设备定时', '/iot/schedules'],
        ['report-subscription', '报表订阅', '/report/subscriptions'],
        ['report-alert', '报表预警', '/report/alerts'],
        ['directory-schedule', '目录同步计划', '/system/directory-sync/sources'],
      ].map(([key, label, path], index) => ({
        key,
        label,
        pending: index < 2 ? 3 : 0,
        running: 0,
        stuck: index < 2 ? 1 : 0,
        failed24h: 0,
        drillDown: { path, label: '查看调度条目' },
      })),
    }),
    ...BUSINESS_SOURCE_DEMOS.map((item) => structuredClone(item)),
  ];
  sources.find((item) => item.key === 'async-task')!.breakdown = Array.from({ length: 6 }, (_, index) => ({
    key: `demo-type-${index}`,
    label: `演示任务类型 ${index + 1}`,
    pending: index === 0 ? 4 : 0,
    running: index === 0 ? 3 : 0,
    stuck: index === 0 ? 1 : 0,
    failed24h: index === 0 ? 3 : 0,
    drillDown: { path: `/system/task-center?tab=tasks&taskType=demo-type-${index}`, label: '查看任务' },
  }));
  const directory = sources.find((item) => item.key === 'directory-sync')!;
  directory.counts.running = mockDirectorySyncRuns.filter((run) => run.status === 'running').length;
  directory.counts.stuck = createDemoStuckJobs('directory-sync').length;
  directory.counts.failed24h = mockDirectorySyncRuns.filter(
    (run) => run.status === 'failed' && run.finishedAt && ageSec(run.finishedAt) < 86400,
  ).length;
  directory.health = directory.counts.stuck > 0 ? 'critical' : directory.counts.failed24h > 0 ? 'warn' : 'ok';
  const backup = sources.find((item) => item.key === 'db-backup')!;
  backup.counts.pending = mockBackups.filter((run) => run.status === 'pending').length;
  backup.counts.running = mockBackups.filter((run) => run.status === 'running').length;
  backup.counts.stuck = createDemoStuckJobs('db-backup').length;
  backup.counts.failed24h = mockBackups.filter(
    (run) => run.status === 'failed' && run.completedAt && ageSec(run.completedAt) < 86400,
  ).length;
  backup.health = backup.counts.stuck > 0 ? 'critical' : backup.counts.failed24h > 0 ? 'warn' : 'ok';
  backup.oldestPendingAgeSec = mockBackups
    .filter((run) => run.status === 'pending')
    .reduce<number | null>((oldest, run) => Math.max(oldest ?? 0, ageSec(run.createdAt)), null);
  const incidents = sources
    .flatMap((item) => (item.counts.stuck > 0 ? createDemoStuckJobs(item.key) : []))
    .sort((a, b) => b.ageSec - a.ageSec || a.title.localeCompare(b.title))
    .slice(0, 20);
  return {
    health: 'critical',
    generatedAt: mockDateTime(),
    totals: sumJobMonitorCounts(
      sources.map((item) => ({ ...item, stuckOnly: item.key === 'drive-rendition' || item.category === 'business' })),
    ),
    incidents,
    workers: {
      available: true,
      reason: null,
      data: {
        total: 3,
        active: 2,
        stale: 1,
        workerRoleActive: 1,
        nodes: [
          {
            nodeId: 'demo-worker-1',
            hostname: 'worker-primary',
            pid: 1420,
            roles: ['worker'],
            version: '2.63.0',
            lastHeartbeatAt: mockDateTimeOffset(-5000),
            runningJobCount: 7,
            stale: false,
          },
          {
            nodeId: 'demo-api-1',
            hostname: 'api-primary',
            pid: 1410,
            roles: ['api'],
            version: '2.63.0',
            lastHeartbeatAt: mockDateTimeOffset(-8000),
            runningJobCount: 0,
            stale: false,
          },
          {
            nodeId: 'demo-worker-2',
            hostname: 'worker-secondary',
            pid: 1430,
            roles: ['worker'],
            version: '2.63.0',
            lastHeartbeatAt: mockDateTimeOffset(-240000),
            runningJobCount: 2,
            stale: true,
          },
        ],
      },
    },
    queues: {
      available: true,
      reason: null,
      data: [
        {
          name: 'async-tasks',
          title: '异步任务执行',
          module: 'platform',
          queued: 12,
          active: 7,
          deferred: 3,
          failed: 1,
          paused: false,
          deadLetter: null,
          deadLetterQueued: 0,
          partition: true,
          notify: true,
          readyOldestSeconds: 42,
          waitP95Seconds: 18.5,
          runP95Seconds: 120.4,
        },
        {
          name: 'workflow-jobs',
          title: '流程作业执行',
          module: 'workflow',
          queued: 3,
          active: 2,
          deferred: 5,
          failed: 2,
          paused: false,
          deadLetter: null,
          deadLetterQueued: 0,
          partition: false,
          notify: true,
          readyOldestSeconds: 9,
          waitP95Seconds: 4.2,
          runP95Seconds: 32.8,
        },
        {
          name: 'export-jobs',
          title: '导出执行',
          module: 'platform',
          queued: 2,
          active: 1,
          deferred: 0,
          failed: 0,
          paused: true,
          deadLetter: 'export-jobs-dlq',
          deadLetterQueued: 1,
          partition: false,
          notify: true,
          readyOldestSeconds: null,
          waitP95Seconds: null,
          runP95Seconds: null,
        },
      ],
    },
    sources,
  };
}

export function createDemoJobMonitorTrend(range: JobMonitorTrendRange): JobMonitorTrend {
  const { windowSec, bucketSec } = MONITOR_HISTORY_RANGE_CONFIG[range];
  const count = Math.min(120, Math.floor(windowSec / bucketSec));
  const step = (windowSec * 1000) / count;
  return {
    points: Array.from({ length: count }, (_, index) => ({
      time: mockDateTimeOffset(-(count - 1 - index) * step),
      backlog: index === 10 ? null : Math.max(0, Math.round(22 + Math.sin(index / 6) * 14)),
      stuck: index === 10 ? null : index > count / 2 ? 1 : 0,
      dead: index === 10 ? null : index > count / 3 ? 2 : 0,
      failed1h: index === 10 ? null : Math.max(0, Math.round(2 + Math.cos(index / 10) * 2)),
    })),
  };
}
