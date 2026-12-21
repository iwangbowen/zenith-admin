import { connectScheduler, provisionSchedulerCatalog, stopAllJobs } from '../lib/pg-boss-scheduler';
import { declareSchedulerQueues } from './scheduler-queues';
import { declareSystemTasks } from './system-tasks';

/** Prepare durable queues and defaults in the deployment migration, before any application role. */
export async function provisionScheduler(): Promise<void> {
  declareSchedulerQueues();
  declareSystemTasks();
  await connectScheduler(true);
  try {
    await provisionSchedulerCatalog();
    const { registerRetentionPolicies } = await import('../lib/retention/index');
    await registerRetentionPolicies();
  } finally {
    await stopAllJobs();
  }
}
