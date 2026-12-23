import { type WorkflowInstance } from '@zenith/shared/workflow';
import { type UrgeTarget } from '@/components/workflow/UrgeModal';

export function pendingUrgeTargets(instance: WorkflowInstance | null | undefined): UrgeTarget[] {
  return (instance?.tasks ?? [])
    .filter((task) => task.status === 'pending')
    .map((task) => ({
      taskId: task.id,
      assigneeId: task.assigneeId ?? null,
      assigneeName: task.assigneeName ?? null,
      nodeName: task.nodeName ?? null,
      instanceTitle: instance?.title ?? null,
    }));
}
