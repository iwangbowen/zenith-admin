import { type DockerPruneVariables } from '@/hooks/queries/docker';
import type { DockerPruneResult } from '@zenith/shared/ops';
import { confirmAndDelete } from '@/components/list-page';

// ─── Prune（清理）辅助 ──────────────────────────────────────────────────────────
export function runPrune(
  variables: DockerPruneVariables,
  title: string,
  content: string,
  prune: (variables: DockerPruneVariables) => Promise<DockerPruneResult>,
): void {
  confirmAndDelete({
    title,
    content,
    okText: '确定清理',
    run: () => prune(variables),
    successMessage: (d) => {
      const parts: string[] = [];
      if (d.containersDeleted) parts.push(`容器 ${d.containersDeleted}`);
      if (d.imagesDeleted) parts.push(`镜像 ${d.imagesDeleted}`);
      if (d.networksDeleted) parts.push(`网络 ${d.networksDeleted}`);
      if (d.volumesDeleted) parts.push(`卷 ${d.volumesDeleted}`);
      const space = d.spaceReclaimed ? `，释放 ${(d.spaceReclaimed / 1024 / 1024).toFixed(1)} MB` : '';
      return `${title}完成：${parts.length ? parts.join('、') : '无可清理项'}${space}`;
    },
  });
}
