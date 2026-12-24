import { Button, Descriptions, Empty, SideSheet } from '@douyinfe/semi-ui';
import { useState } from 'react';
import type { ReportDataset } from '@zenith/shared/report';
import PageLoading from '@/components/PageLoading';
import { parseListDeepLinkId, useListDeepLink } from '@/hooks/useListDeepLink';
import { useReportDatasetDetail } from '@/hooks/queries/report-datasets';
import { renderReportDatasourceTypeTag } from './report-datasource-ui';

export function DatasetLinkDetail({ onEdit }: Readonly<{ onEdit?: (dataset: ReportDataset) => void }>) {
  const [id, setId] = useState<number>();
  useListDeepLink(['resourceId'], ({ resourceId }) => setId(parseListDeepLinkId(resourceId)));
  const query = useReportDatasetDetail(id);
  const dataset = query.data;
  const close = () => setId(undefined);

  return (
    <SideSheet
      title={dataset ? `数据集详情 · ${dataset.name}` : '数据集详情'}
      visible={id !== undefined}
      onCancel={close}
      width={560}
    >
      {query.isLoading && <PageLoading inline />}
      {query.isError && <Empty description="数据集不存在或无权查看" />}
      {dataset && (
        <>
          <Descriptions
            data={[
              { key: '数据集 ID', value: dataset.id },
              { key: '类型', value: renderReportDatasourceTypeTag(dataset.type) },
              { key: '字段数', value: dataset.fields.length },
            ]}
          />
          {onEdit && (
            <Button
              onClick={() => {
                close();
                onEdit(dataset);
              }}
            >
              编辑数据集
            </Button>
          )}
        </>
      )}
    </SideSheet>
  );
}
