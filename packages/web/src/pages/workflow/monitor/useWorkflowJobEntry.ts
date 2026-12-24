import { enumValueOf } from '@zenith/shared/core';
import { WORKFLOW_JOB_STATUSES, type WorkflowJobStatus } from '@zenith/shared/workflow';
import { parseListDeepLinkId, useListDeepLink } from '@/hooks/useListDeepLink';
import { useListUrl } from '@/hooks/useListUrl';
import { useTabScopedSelection } from '@/hooks/useTabScopedSelection';
import { encodeListFilters } from '@/lib/list-url-state';

export const WORKFLOW_JOBS_URL_KEY = 'workflowJobs';
export const JOB_SEARCH_DEFAULTS: { status?: WorkflowJobStatus; keyword: string } = {
  status: undefined,
  keyword: '',
};

export function useWorkflowJobEntry(activeTab: string) {
  const [jobId, setJobId] = useTabScopedSelection<number>(activeTab, 'jobs');
  const list = useListUrl(WORKFLOW_JOBS_URL_KEY);
  useListDeepLink(
    ['status', 'jobId'],
    ({ status: rawStatus, jobId }) => {
      const status = enumValueOf(WORKFLOW_JOB_STATUSES, rawStatus);
      const id = parseListDeepLinkId(jobId);
      if (status) {
        const filters = encodeListFilters({ ...JOB_SEARCH_DEFAULTS, status }, JOB_SEARCH_DEFAULTS);
        list.update({ filters, page: null }, true);
      }
      if (status || id !== undefined) setJobId(id);
    },
    {
      getNextParams: ({ status, jobId }) =>
        enumValueOf(WORKFLOW_JOB_STATUSES, status) || parseListDeepLinkId(jobId) ? { tab: 'jobs' } : undefined,
    },
  );
  return { jobId, setJobId };
}
