import { useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { toHistoryState } from '@/lib/router-core';
import { Form, Radio, Toast, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { useExportJobRunner } from '@/hooks/useExportJobRunner';
import ReportParamDialog from '@/components/ReportParamDialog';
import { buildReportParamInitialValues } from '@/components/report-param-utils';
import { createdAtColumn, EMPTY_PLACEHOLDER, renderEllipsis, useServerTableSort } from '@/utils/table-columns';
import { reportPrintSortFields } from '@zenith/shared/report';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import { useReportDesignerDatasets } from '@/hooks/queries/report-designer';
import {
  useBatchReportPrintTemplateStatus,
  useCloneReportPrintTemplate,
  useDeleteReportPrintTemplates,
  useRenderReportPrintTemplate,
  useReportPrintTemplateList,
  useSaveReportPrintTemplate,
} from '@/hooks/queries/report-print';
import PrintPreviewModal from './PrintPreviewModal';
import { REPORT_PRINT_ENTITY_KIND_LABELS, reportPrintContract } from '@zenith/shared/report';
import type {
  CreateReportPrintTemplateInput,
  ReportPrintRenderResult,
  ReportPrintSourceType,
  ReportPrintTemplate,
  UpdateReportPrintTemplateInput,
} from '@zenith/shared/report';
import type { ExportJobFormat } from '@zenith/shared/tasks';
import { useDictItems } from '@/hooks/useDictItems';
import { ReportFolderFilter, ReportOwnerFilter } from './report-filters';
import { ReportOwnerFolderFields } from './report-form-fields';
import { useReportOwnerFolderOptions } from './report-lookups';
import { BatchStatusButtons, CreateButton } from '@/components/toolbar-controls';
import {
  batchStatusHandler,
  deleteAction,
  ListSearchToolbar,
  useStatusToggle,
  useRowSelection,
} from '@/components/list-page';
import { useListPage } from '@/hooks/useListPage';
import { EditFormModal } from '@/components/EditFormModal';

export default function PrintTemplatesPage() {
  const { options: statusOptions } = useDictItems('common_status');
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const exportResolveRef = useRef<((value: Record<string, unknown> | null) => void) | null>(null);

  const { selectedRowKeys, clear: clearSelection, rowSelection } = useRowSelection();
  const { sort, sortColumn, changeSort } = useServerTableSort(reportPrintSortFields, { urlKey: 'list' });
  const page = useListPage({
    urlKey: 'list',
    contract: reportPrintContract,
    useList: useReportPrintTemplateList,
    extraQuery: sort,
    table: { empty: '暂无数据', rowSelection: hasPermission('report:print:update') ? rowSelection : undefined },
  });
  const { tableProps } = page;
  // 新增 / 编辑弹窗中的数据来源（控制数据集选择器显隐）；打开弹窗时随记录回填
  const [dialogSourceType, setDialogSourceType] = useState<ReportPrintSourceType>('dataset');
  const [previewVisible, setPreviewVisible] = useState(false);
  const [previewResult, setPreviewResult] = useState<ReportPrintRenderResult | null>(null);
  const [previewParams, setPreviewParams] = useState<Record<string, unknown>>({});
  const [paramDialogVisible, setParamDialogVisible] = useState(false);
  const [paramDialogContext, setParamDialogContext] = useState<{
    record: ReportPrintTemplate;
    mode: 'preview' | 'export';
    format?: ExportJobFormat;
  } | null>(null);

  const { userOptions, folderOptions } = useReportOwnerFolderOptions('print_template');
  const datasetsQuery = useReportDesignerDatasets();
  const datasets = datasetsQuery.data ?? [];
  const saveMutation = useSaveReportPrintTemplate();
  const toggleStatusMutation = useSaveReportPrintTemplate();
  const batchStatusMutation = useBatchReportPrintTemplateStatus();
  const cloneMutation = useCloneReportPrintTemplate();
  const deleteMutation = useDeleteReportPrintTemplates();
  const renderMutation = useRenderReportPrintTemplate();
  const exportRunner = useExportJobRunner();
  const statusToggle = useStatusToggle<ReportPrintTemplate>({
    toggle: (record, checked) =>
      toggleStatusMutation.mutateAsync({ id: record.id, values: { status: checked ? 'enabled' : 'disabled' } }),
    confirmDisable: (record) => ({
      title: '确认停用',
      content: `停用后「${record.name}」将不可用于打印报表，确认停用？`,
    }),
    disabled: !hasPermission('report:print:update'),
  });

  const printModal = useEditModal<
    ReportPrintTemplate,
    Record<string, unknown>,
    CreateReportPrintTemplateInput | UpdateReportPrintTemplateInput
  >({
    entityName: '打印模板',
    save: saveMutation,
    defaults: { status: 'enabled', sourceType: 'dataset' },
    labelWidth: 72,
    toValues: (record) => ({
      name: record.name,
      ownerId: record.ownerId ?? undefined,
      folderId: record.folderId ?? undefined,
      sourceType: record.sourceType,
      datasetId: record.datasetId ?? undefined,
      status: record.status,
      remark: record.remark ?? '',
    }),
    beforeSave: (values) => {
      const sourceType = values.sourceType === 'entity' ? 'entity' : 'dataset';
      return {
        name: String(values.name ?? '').trim(),
        ownerId: values.ownerId ? Number(values.ownerId) : null,
        folderId: values.folderId ? Number(values.folderId) : null,
        sourceType,
        // 审批单模板：实体类型固定，参照流程在设计器里选择
        entityKind: sourceType === 'entity' ? 'workflow_instance' : null,
        datasetId: sourceType === 'dataset' && values.datasetId ? Number(values.datasetId) : null,
        status: values.status as ReportPrintTemplate['status'],
        remark: values.remark ? String(values.remark) : undefined,
      };
    },
    onSaved: (saved, { isEdit }) => {
      if (!isEdit)
        void navigate({
          href: `/report/print/${saved.id}/design`,
          state: toHistoryState({ tabTitle: `设计·${saved.name}` }),
        });
    },
  });

  async function handleClone(record: ReportPrintTemplate) {
    const cloned = await cloneMutation.mutateAsync({ params: { id: record.id }, body: {} });
    Toast.success(`已复制为「${cloned.name}」`);
  }

  const handleBatchStatus = batchStatusHandler({
    selectedRowKeys,
    clearSelection,
    run: (ids, status) => batchStatusMutation.mutateAsync({ body: { ids, status } }),
    confirm: 'always',
    entity: '个打印模板',
  });

  async function runPreview(record: ReportPrintTemplate, values: Record<string, unknown>) {
    setPreviewVisible(true);
    setPreviewResult(null);
    setPreviewParams(values);
    const result = await renderMutation.mutateAsync({
      params: { id: record.id },
      body: { params: values, limit: 300 },
    });
    setPreviewResult(result);
  }

  async function openPreview(record: ReportPrintTemplate) {
    // 无参数模板直接生成预览，跳过参数弹窗
    if ((record.params ?? []).length === 0) {
      await runPreview(record, {});
      return;
    }
    setPreviewParams(buildReportParamInitialValues(record.params ?? []));
    setParamDialogContext({ record, mode: 'preview' });
    setParamDialogVisible(true);
  }

  async function resolveExportQuery(record: ReportPrintTemplate, format: ExportJobFormat) {
    if ((record.params ?? []).length === 0) {
      return { templateId: record.id, params: {} };
    }
    return await new Promise<Record<string, unknown> | null>((resolve) => {
      setPreviewParams(buildReportParamInitialValues(record.params ?? []));
      setParamDialogContext({ record, mode: 'export', format });
      setParamDialogVisible(true);
      exportResolveRef.current = resolve;
    });
  }

  async function handleExport(record: ReportPrintTemplate, format: ExportJobFormat) {
    const query = await resolveExportQuery(record, format);
    if (!query) return;
    await exportRunner.runExport({
      entity: 'report.print',
      format,
      query,
      executionMode: 'auto',
    });
  }

  async function handleParamSubmit(values: Record<string, unknown>) {
    const context = paramDialogContext;
    setParamDialogVisible(false);
    setParamDialogContext(null);
    if (!context) return;
    if (context.mode === 'preview') {
      await runPreview(context.record, values);
      return;
    }
    exportResolveRef.current?.({
      templateId: context.record.id,
      params: values,
    });
    exportResolveRef.current = null;
  }

  function handleParamCancel() {
    setParamDialogVisible(false);
    if (paramDialogContext?.mode === 'export') {
      exportResolveRef.current?.(null);
      exportResolveRef.current = null;
    }
    setParamDialogContext(null);
  }

  const columns: ColumnProps<ReportPrintTemplate>[] = [
    {
      title: '名称',
      dataIndex: 'name',
      minWidth: 200,
      ...sortColumn('name'),
      render: (v: string, record: ReportPrintTemplate) =>
        hasPermission('report:print:list') && record.sourceType !== 'entity' ? (
          <Typography.Text link ellipsis={{ showTooltip: true }} onClick={() => void openPreview(record)}>
            {v}
          </Typography.Text>
        ) : (
          renderEllipsis(v)
        ),
    },
    {
      title: '数据来源',
      dataIndex: 'datasetName',
      width: 160,
      render: (v: string | null, record: ReportPrintTemplate) =>
        record.sourceType === 'entity' ? (
          <Typography.Text>
            {REPORT_PRINT_ENTITY_KIND_LABELS[record.entityKind ?? 'workflow_instance']}
            {record.entityRefId ? '' : '（通用）'}
          </Typography.Text>
        ) : (
          renderEllipsis(v ?? '')
        ),
    },
    { title: '负责人', dataIndex: 'ownerName', width: 180, render: (v: string | null) => renderEllipsis(v) },
    { title: '目录', dataIndex: 'folderName', width: 140, render: (v: string | null) => v || EMPTY_PLACEHOLDER },
    { title: '备注', dataIndex: 'remark', width: 200, render: renderEllipsis },
    { ...createdAtColumn, ...sortColumn('createdAt') },
    statusToggle.column(),
    createOperationColumn<ReportPrintTemplate>({
      width: 240,
      desktopInlineKeys: ['design', 'preview', 'edit'],
      actions: (record) => [
        ...(hasPermission('report:print:update')
          ? [
              {
                key: 'design',
                label: '设计',
                onClick: () =>
                  void navigate({
                    href: `/report/print/${record.id}/design`,
                    state: toHistoryState({ tabTitle: `设计·${record.name}` }),
                  }),
              },
            ]
          : []),
        // 实体模板没有数据集可取数：预览 / 导出在审批实例详情或设计器的样例预览中进行
        ...(hasPermission('report:print:list') && record.sourceType !== 'entity'
          ? [{ key: 'preview', label: '预览', onClick: () => void openPreview(record) }]
          : []),
        ...(hasPermission('report:print:update')
          ? [
              {
                key: 'edit',
                label: '编辑',
                onClick: () => {
                  setDialogSourceType(record.sourceType);
                  printModal.openEdit(record);
                },
              },
            ]
          : []),
        {
          key: 'governance',
          label: '权限与转移',
          onClick: () =>
            void navigate({ href: `/report/governance?resourceType=print_template&resourceId=${record.id}` }),
        },
        ...(hasPermission('report:print:create')
          ? [{ key: 'clone', label: '复制', onClick: () => void handleClone(record) }]
          : []),
        ...(hasPermission('report:print:list') && record.sourceType !== 'entity'
          ? [
              {
                key: 'exportXlsx',
                label: '导出 XLSX',
                dividerBefore: true,
                loading: exportRunner.isPending,
                onClick: () => handleExport(record, 'xlsx'),
              },
              {
                key: 'exportPdf',
                label: '导出 PDF',
                loading: exportRunner.isPending,
                onClick: () => handleExport(record, 'pdf'),
              },
              {
                key: 'exportDocx',
                label: '导出 Word',
                loading: exportRunner.isPending,
                onClick: () => handleExport(record, 'docx'),
              },
            ]
          : []),
        {
          ...deleteAction({
            hidden: !hasPermission('report:print:delete'),
            title: '确定要删除吗？',
            content: '删除后不可恢复',
            run: () => deleteMutation.mutateAsync([record.id]),
          }),
          dividerBefore: true,
        },
      ],
    }),
  ];

  const batchStatusButtons =
    selectedRowKeys.length > 0 && hasPermission('report:print:update') ? (
      <BatchStatusButtons count={selectedRowKeys.length} onChange={handleBatchStatus} />
    ) : null;

  return (
    <div className="page-container">
      <ListSearchToolbar
        page={page}
        filters={['keyword', 'ownerId', 'folderId', 'status']}
        overrides={{
          ownerId: (p) => <ReportOwnerFilter items={userOptions} {...p.bind('ownerId')} />,
          folderId: (p) => <ReportFolderFilter items={folderOptions} {...p.bind('folderId')} />,
        }}
        create={
          <CreateButton
            permission="report:print:create"
            onClick={() => {
              setDialogSourceType('dataset');
              printModal.openCreate();
            }}
          />
        }
        actions={batchStatusButtons}
        filterTitle="打印模板筛选"
      />

      <ConfigurableTable<ReportPrintTemplate>
        columns={columns}
        onChange={(change) => changeSort(change, page.resetPage)}
        {...tableProps}
      />

      <EditFormModal
        modal={printModal}
        width={560}
        formProps={{
          onValueChange: (values: Record<string, unknown>) =>
            setDialogSourceType(values.sourceType === 'entity' ? 'entity' : 'dataset'),
        }}
      >
        <Form.Input
          field="name"
          label="名称"
          rules={[{ required: true, message: '请输入名称' }]}
          maxLength={64}
          showClear
          placeholder="如：销售出库单"
        />
        <ReportOwnerFolderFields userOptions={userOptions} folderOptions={folderOptions} />
        <Form.RadioGroup
          field="sourceType"
          label="数据来源"
          type="button"
          disabled={printModal.isEdit}
          extraText={printModal.isEdit ? '数据来源创建后不可更改' : '审批单模板在渲染时由流程实例注入数据，无需数据集'}
        >
          <Radio value="dataset">报表数据集</Radio>
          <Radio value="entity">{REPORT_PRINT_ENTITY_KIND_LABELS.workflow_instance}</Radio>
        </Form.RadioGroup>
        <div style={{ display: dialogSourceType === 'entity' ? 'none' : undefined }}>
          <Form.Select
            field="datasetId"
            label="数据集"
            placeholder="可先不绑定，设计时再选择"
            optionList={datasets.map((d) => ({ value: d.id, label: d.name }))}
            style={{ width: '100%' }}
            showClear
          />
        </div>
        <Form.Select field="status" label="状态" style={{ width: '100%' }} optionList={statusOptions} />
        <Form.TextArea field="remark" label="备注" maxLength={256} autosize={{ minRows: 1, maxRows: 3 }} />
      </EditFormModal>

      <ReportParamDialog
        visible={paramDialogVisible}
        title={paramDialogContext?.mode === 'preview' ? '预览参数' : '导出参数'}
        params={paramDialogContext?.record.params ?? []}
        initialValues={previewParams}
        loading={renderMutation.isPending}
        confirmText={paramDialogContext?.mode === 'preview' ? '生成预览' : '继续导出'}
        onCancel={handleParamCancel}
        onSubmit={(values) => void handleParamSubmit(values)}
      />

      <PrintPreviewModal
        visible={previewVisible}
        loading={renderMutation.isPending}
        result={previewResult}
        params={previewParams}
        onClose={() => setPreviewVisible(false)}
      />
    </div>
  );
}
