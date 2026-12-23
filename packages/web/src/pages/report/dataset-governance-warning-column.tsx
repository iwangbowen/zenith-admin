import type { ReportDataset } from '@zenith/shared/report';
import { overflowTagColumn } from '@/utils/table-columns';

export interface DatasetGovernanceWarning {
  anomalies: number;
  deprecated: boolean;
}

/** 数据集列表「治理提示」列：质量异常数与弃用标记（无权限时由调用方整列隐藏） */
export function datasetGovernanceWarningColumn(warningMap: ReadonlyMap<number, DatasetGovernanceWarning>) {
  return overflowTagColumn<ReportDataset>({
    title: '治理提示',
    dataIndex: '__warnings',
    width: 170,
    contentWidth: 138,
    getItems: (_, record) => {
      const warning = warningMap.get(record.id);
      if (!warning) return [];
      return [
        ...(warning.anomalies > 0
          ? [{ key: 'anomalies', label: `质量异常 ${warning.anomalies}`, color: 'orange' as const }]
          : []),
        ...(warning.deprecated ? [{ key: 'deprecated', label: '已弃用', color: 'red' as const }] : []),
      ];
    },
    tagSize: 'small',
  });
}
