/** 分析页通用「保存 / 加载 / 删除报表」控件：配置由调用方序列化为 JSON，加载时原样回填。 */
import { useState } from 'react';
import { Button, Dropdown, Input, Toast } from '@douyinfe/semi-ui';
import { Bookmark, Trash2 } from 'lucide-react';
import { AppModal } from '@/components/AppModal';
import { FilterSelect } from '@/components/search-filters';
import { confirmAndDelete } from '@/components/list-page';
import { useDeleteReport, useSavedReports, useSaveReport } from '@/hooks/queries/analytics';
import { usePermission } from '@/hooks/usePermission';
import {
  ANALYTICS_SAVED_REPORT_VISIBILITY_OPTIONS,
  ANALYTICS_SAVED_REPORT_TYPE_LABELS,
} from '@zenith/shared/analytics';
import type {
  AnalyticsSavedReport,
  AnalyticsSavedReportType,
  AnalyticsSavedReportVisibility,
} from '@zenith/shared/analytics';

export function AnalyticsSavedReportControls({
  reportType,
  config,
  onLoad,
  saveDisabled = false,
}: Readonly<{
  reportType: AnalyticsSavedReportType;
  config: Record<string, unknown>;
  onLoad: (config: Record<string, unknown>, report: AnalyticsSavedReport) => void;
  saveDisabled?: boolean;
}>) {
  const { hasPermission } = usePermission();
  const canManage = hasPermission('analytics:report:manage');
  const savedReportsQuery = useSavedReports(reportType, canManage);
  const saveMutation = useSaveReport();
  const deleteMutation = useDeleteReport();
  const reports = savedReportsQuery.data?.list ?? [];
  const [visible, setVisible] = useState(false);
  const [name, setName] = useState('');
  const [visibility, setVisibility] = useState<AnalyticsSavedReportVisibility>('team');

  const save = async () => {
    if (!name.trim()) {
      Toast.warning('请输入报表名称');
      return;
    }
    await saveMutation.mutateAsync({
      body: {
        name: name.trim(),
        reportType,
        visibility,
        config,
      },
    });
    Toast.success('已保存');
    setVisible(false);
    setName('');
  };

  if (!canManage) return null;

  return (
    <>
      <Button icon={<Bookmark size={14} />} disabled={saveDisabled} onClick={() => setVisible(true)}>
        保存报表
      </Button>
      <Dropdown
        trigger="click"
        position="bottomLeft"
        render={
          <Dropdown.Menu>
            {reports.length === 0 && (
              <Dropdown.Item disabled>暂无保存的{ANALYTICS_SAVED_REPORT_TYPE_LABELS[reportType]}报表</Dropdown.Item>
            )}
            {reports.map((report) => (
              <Dropdown.Item key={report.id}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%' }}>
                  <span style={{ flex: 1, cursor: 'pointer' }} onClick={() => onLoad(report.config, report)}>
                    {report.name}
                  </span>
                  <Button
                    theme="borderless"
                    type="danger"
                    size="small"
                    icon={<Trash2 size={12} />}
                    onClick={(e) => {
                      e.stopPropagation();
                      confirmAndDelete({
                        title: `删除报表「${report.name}」？`,
                        run: () => deleteMutation.mutateAsync({ params: { id: report.id } }),
                        successMessage: '已删除',
                      });
                    }}
                  />
                </div>
              </Dropdown.Item>
            ))}
          </Dropdown.Menu>
        }
      >
        <Button loading={savedReportsQuery.isFetching}>加载报表 ({reports.length})</Button>
      </Dropdown>

      <AppModal
        title={`保存${ANALYTICS_SAVED_REPORT_TYPE_LABELS[reportType]}报表`}
        visible={visible}
        onCancel={() => setVisible(false)}
        onOk={() => void save()}
        confirmLoading={saveMutation.isPending}
        closeOnEsc
        width={480}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <Input placeholder="报表名称" value={name} onChange={setName} />
          <FilterSelect
            items={ANALYTICS_SAVED_REPORT_VISIBILITY_OPTIONS}
            value={visibility}
            placeholder="可见范围"
            onChange={(value) => setVisibility(value as AnalyticsSavedReportVisibility)}
          />
        </div>
      </AppModal>
    </>
  );
}
