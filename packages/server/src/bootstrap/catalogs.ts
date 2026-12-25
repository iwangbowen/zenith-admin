/** Role-independent application composition. Registries are complete before ingress starts. */
import { registerImportDefinitions } from './import-definitions';
import { registerExportDefinitions } from './export-definitions';
import { registerJobSources } from './job-monitor-sources';
import { registerMonitorMetricSources } from './monitor-metric-sources';
import { sealImportRegistry } from '../lib/import-center/registry';
import { sealExportRegistry } from '../lib/export-center/registry';
import { sealJobSourceRegistry } from '../lib/job-monitor/registry';

import { registerWorkflowIntegrations } from './workflow-business-adapters';
import { registerAccessTaskHandlers } from '../services/identity/access-tasks';
import { cmsPublishingTaskScopedWhere } from '../services/cms/cms-publishing-access';
import { cmsPublishingAction } from '../services/cms/cms-publishing.service';
import { registerCmsPublishingTaskPolicy } from '../services/tasks/public/access';
import { registerDomainEventRecorder } from '../lib/ports/domain-event-port';
import { recordDomainEvent, recordNewDomainEvents } from '../services/platform/relations/events.service';
import { registerCommandEffectLoader } from '../lib/command-kernel/effects';

let declared = false;

export function declareApplicationCatalogs(): void {
  if (declared) return;
  // DomainEvent 端口接线（② Phase 4）：lib 层经端口记录领域事件，实现由本组合根注入
  registerDomainEventRecorder({
    record: (tx, input) => recordDomainEvent(tx, input),
    recordNewBatch: recordNewDomainEvents,
  });
  registerCommandEffectLoader(async () => {
    const { loadCommandEffectHandlers } = await import('../services/command-effects');
    loadCommandEffectHandlers();
  });
  registerWorkflowIntegrations();
  registerAccessTaskHandlers();
  registerCmsPublishingTaskPolicy({ where: cmsPublishingTaskScopedWhere, retry: cmsPublishingAction });
  registerImportDefinitions();
  registerExportDefinitions();
  registerJobSources();
  registerMonitorMetricSources();
  sealImportRegistry();
  sealExportRegistry();
  sealJobSourceRegistry();
  declared = true;
}
