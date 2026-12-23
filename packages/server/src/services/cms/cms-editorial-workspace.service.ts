import { and, desc, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import {
  cmsContentContract,
  cmsOperationsContract,
  CMS_WORKSPACE_QUEUES,
  type CmsWorkspaceItem,
} from '@zenith/shared/cms';
import type { QueryOutputOf } from '@zenith/shared/core';
import { db } from '../../db';
import {
  cmsContents,
  cmsContentWorkingCopies,
  cmsContentReviewPolicies,
  cmsEditorialNotes,
  cmsEditorialTasks,
  cmsFeedbackCases,
  users,
} from '../../db/schema';
import { currentUser, hasPermission } from '../../lib/context';
import { APP_TIME_ZONE, formatNullableDateTime } from '../../lib/datetime';
import { buildListResult } from '../../lib/list-query';
import { buildWhere, keywordCondition, withPagination } from '../../lib/where-helpers';
import { assertSiteAccess } from './cms-sites.service';
import { buildCmsContentListWhere } from './cms-contents-query.service';
import { cmsWallClockAt } from './cms-wall-clock';
import { cmsWorkingHasUnpublishedChanges } from './cms-content-change-state';
import { cmsEditorialTaskVisibility } from './cms-editorial-tasks.service';

type Queue = (typeof CMS_WORKSPACE_QUEUES)[number];
export async function getCmsEditorialWorkspace(q: QueryOutputOf<typeof cmsOperationsContract.workspace>) {
  if (!(await hasPermission('cms:site:list'))) throw new HTTPException(403, { message: '没有查看站点列表的权限' });
  await assertSiteAccess(q.siteId);
  const actor = currentUser().userId;
  const [contentAllowed, reviewAllowed, feedbackAllowed, tasksAllowed] = await Promise.all([
    hasPermission('cms:content:list'),
    hasPermission('cms:content:audit'),
    hasPermission('cms:form:list'),
    hasPermission('cms:editorial-task:manage'),
  ]);
  const contentScope = contentAllowed
    ? await buildCmsContentListWhere(cmsContentContract.list.query.parse({ siteId: q.siteId }))
    : sql`false`;
  const taskScope = await cmsEditorialTaskVisibility(q.siteId);
  const workingOwner = sql<number>`nullif(${cmsContentWorkingCopies.snapshot}->>'ownerId','')::integer`;
  const due = sql<string | null>`${cmsContentWorkingCopies.snapshot}->>'dueAt'`;
  const queueConditions: Record<Queue, SQL | undefined> = {
    mine: or(eq(workingOwner, actor), and(isNull(workingOwner), eq(cmsContents.createdBy, actor))),
    review: eq(cmsContentWorkingCopies.editorialStatus, 'pending'),
    overdue: and(ne(cmsContentWorkingCopies.editorialStatus, 'clean'), sql`${cmsWallClockAt(due)} < now()`),
    notes: sql`exists (select 1 from ${cmsEditorialNotes} where ${cmsEditorialNotes.contentId}=${cmsContents.id} and ${cmsEditorialNotes.resolved}=false)`,
    unpublished: cmsWorkingHasUnpublishedChanges(),
    feedback: undefined,
    tasks: undefined,
    reviews: buildWhere(
      eq(cmsContents.status, 'published'),
      sql`exists(select 1 from ${cmsContentReviewPolicies} where ${cmsContentReviewPolicies.contentId}=${cmsContents.id}
      and ${cmsContentReviewPolicies.enabled}=true and (${cmsContentReviewPolicies.ownerId} is null or ${cmsContentReviewPolicies.ownerId}=${actor})
      and (${cmsContentReviewPolicies.nextReviewAt}<=now() or jsonb_array_length(${cmsContentReviewPolicies.issues})>0))`,
    ),
  };
  const allowed = (queue: Queue) =>
    queue === 'feedback'
      ? feedbackAllowed
      : queue === 'tasks'
        ? tasksAllowed
        : contentAllowed && (queue !== 'review' || reviewAllowed);
  const contentWhere = (queue: Queue, keyword?: string) =>
    buildWhere(
      contentScope,
      sql`exists (select 1 from ${cmsContentWorkingCopies} where ${buildWhere(eq(cmsContentWorkingCopies.contentId, cmsContents.id), queueConditions[queue], keywordCondition(keyword, [sql`${cmsContentWorkingCopies.snapshot}->>'title'`]))})`,
    );
  const feedbackWhere = (keyword?: string) =>
    buildWhere(
      eq(cmsFeedbackCases.siteId, q.siteId),
      inArray(cmsFeedbackCases.status, ['new', 'processing']),
      or(isNull(cmsFeedbackCases.ownerId), eq(cmsFeedbackCases.ownerId, actor)),
      keywordCondition(keyword, [cmsFeedbackCases.title]),
    );
  const tasksWhere = (keyword?: string) =>
    buildWhere(
      eq(cmsEditorialTasks.siteId, q.siteId),
      taskScope,
      inArray(cmsEditorialTasks.status, ['open', 'in_progress', 'edit_done', 'online', 'observing']),
      or(isNull(cmsEditorialTasks.ownerId), eq(cmsEditorialTasks.ownerId, actor)),
      keywordCondition(keyword, [cmsEditorialTasks.title]),
    );
  const counters = await Promise.all(
    CMS_WORKSPACE_QUEUES.map(async (queue) => ({
      queue,
      available: allowed(queue),
      count: !allowed(queue)
        ? 0
        : queue === 'feedback'
          ? await db.$count(cmsFeedbackCases, feedbackWhere())
          : queue === 'tasks'
            ? await db.$count(cmsEditorialTasks, tasksWhere())
            : await db.$count(cmsContents, contentWhere(queue)),
    })),
  );
  const queue = q.queue ?? counters.find((counter) => counter.available)?.queue ?? 'tasks';
  if (!allowed(queue)) throw new HTTPException(403, { message: '没有查看此工作队列的权限' });
  let result;
  if (queue === 'feedback') {
    const where = feedbackWhere(q.keyword);
    result = await buildListResult({
      page: q.page,
      pageSize: q.pageSize,
      count: () => db.$count(cmsFeedbackCases, where),
      rows: () =>
        withPagination(
          db
            .select({
              id: cmsFeedbackCases.id,
              title: cmsFeedbackCases.title,
              status: cmsFeedbackCases.status,
              ownerName: users.nickname,
              dueAt: cmsFeedbackCases.dueAt,
            })
            .from(cmsFeedbackCases)
            .leftJoin(users, eq(users.id, cmsFeedbackCases.ownerId))
            .where(where)
            .orderBy(desc(cmsFeedbackCases.id))
            .$dynamic(),
          q.page,
          q.pageSize,
        ),
      map: (row): CmsWorkspaceItem => ({
        ...row,
        dueAt: formatNullableDateTime(row.dueAt),
        kind: 'feedback',
        href: `/cms/forms?site=${q.siteId}&feedback=${row.id}`,
      }),
    });
  } else if (queue === 'tasks') {
    const where = tasksWhere(q.keyword);
    result = await buildListResult({
      page: q.page,
      pageSize: q.pageSize,
      count: () => db.$count(cmsEditorialTasks, where),
      rows: () =>
        withPagination(
          db
            .select({
              id: cmsEditorialTasks.id,
              title: cmsEditorialTasks.title,
              status: cmsEditorialTasks.status,
              ownerName: users.nickname,
              dueAt: cmsEditorialTasks.dueAt,
            })
            .from(cmsEditorialTasks)
            .leftJoin(users, eq(users.id, cmsEditorialTasks.ownerId))
            .where(where)
            .orderBy(desc(cmsEditorialTasks.id))
            .$dynamic(),
          q.page,
          q.pageSize,
        ),
      map: (row): CmsWorkspaceItem => ({
        ...row,
        dueAt: formatNullableDateTime(row.dueAt),
        kind: 'task',
        href: `/cms/workspace?siteId=${q.siteId}&task=${row.id}`,
      }),
    });
  } else {
    const where = contentWhere(queue, q.keyword);
    const reviewOwner = sql<
      number | null
    >`(select owner_id from ${cmsContentReviewPolicies} where content_id=${cmsContents.id})`;
    const reviewDue = sql<
      string | null
    >`(select to_char(next_review_at at time zone ${APP_TIME_ZONE},'YYYY-MM-DD HH24:MI:SS') from ${cmsContentReviewPolicies} where content_id=${cmsContents.id})`;
    result = await buildListResult({
      page: q.page,
      pageSize: q.pageSize,
      count: () => db.$count(cmsContents, where),
      rows: () =>
        withPagination(
          db
            .select({
              id: cmsContents.id,
              title: sql<string>`${cmsContentWorkingCopies.snapshot}->>'title'`,
              status: cmsContentWorkingCopies.editorialStatus,
              ownerName: users.nickname,
              dueAt: queue === 'reviews' ? reviewDue : due,
            })
            .from(cmsContents)
            .innerJoin(cmsContentWorkingCopies, eq(cmsContentWorkingCopies.contentId, cmsContents.id))
            .leftJoin(users, eq(users.id, queue === 'reviews' ? reviewOwner : workingOwner))
            .where(where)
            .orderBy(desc(cmsContents.id))
            .$dynamic(),
          q.page,
          q.pageSize,
        ),
      map: (row): CmsWorkspaceItem => ({
        ...row,
        kind: 'content',
        href: `/cms/contents/edit?id=${row.id}&site=${q.siteId}${queue === 'reviews' ? '&tab=reviews' : ''}`,
      }),
    });
  }
  return { ...result, counters };
}
