import { reportEnvironmentPromotions } from '../../db/schema';
import { pickEntity } from '../../lib/entity-map';
import { reportEnvironmentPromotionSchema } from '@zenith/shared/report';
import type {
  ReportEnvironmentPromotion,
  ReportEnvironmentPromotionActionInput,
  ReportPromotionStatus,
} from '@zenith/shared/report';

export type PromotionRow = typeof reportEnvironmentPromotions.$inferSelect & {
  sourceEnvironment?: { name: string } | null;
  targetEnvironment?: { name: string } | null;
};

export function mapReportEnvironmentPromotion(
  row: PromotionRow,
  resourceName?: string | null,
): ReportEnvironmentPromotion {
  return pickEntity(reportEnvironmentPromotionSchema, row, {
    resourceName: resourceName ?? null,
    sourceEnvironmentName: row.sourceEnvironment?.name ?? null,
    targetEnvironmentName: row.targetEnvironment?.name ?? null,
  });
}

export function isPromotionTransitionAllowed(
  from: ReportPromotionStatus,
  action: ReportEnvironmentPromotionActionInput['action'],
): boolean {
  return (
    (action === 'approve' && from === 'pending') ||
    (action === 'deploy' && from === 'approved') ||
    (action === 'cancel' && (from === 'pending' || from === 'approved')) ||
    (action === 'rollback' && from === 'succeeded')
  );
}
