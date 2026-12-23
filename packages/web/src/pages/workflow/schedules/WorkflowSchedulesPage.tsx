import { workflowScheduleSortFields } from '@zenith/shared/workflow';
import { FormJsonEditor } from '@/components/JsonEditor';
import { useMemo, useState } from 'react';
import { Form, Space, Tag, Toast, Tooltip, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { workflowScheduleContract, workflowScheduleCronSchema, type WorkflowSchedule } from '@zenith/shared/workflow';
import DateTimeText from '@/components/DateTimeText';
import { CronBuilderPopover } from '@/components/CronBuilderPopover';
import ConfigurableTable from '@/components/ConfigurableTable';
import { FormTimezoneSelect } from '@/components/FormTimezoneSelect';
import { usePermission } from '@/hooks/usePermission';
import { usePublishedWorkflowDefinitions, useWorkflowDefinitionDetail } from '@/hooks/queries/workflow-definitions';
import { toUserOptions, useAllUsers } from '@/hooks/queries/users';
import {
  useDeleteWorkflowSchedules,
  useRunWorkflowSchedule,
  useSaveWorkflowSchedule,
  useWorkflowScheduleList,
} from '@/hooks/queries/workflow-schedules';
import { useDictItems } from '@/hooks/useDictItems';
import { CreateButton } from '@/components/toolbar-controls';
import { ListSearchToolbar, useCrudOperationColumn } from '@/components/list-page';
import { useEditModal } from '@/hooks/useEditModal';
import { abortSubmit } from '@/lib/abort-submit';
import { useServerTableSort, dateTimeColumn, enabledStatusColumn } from '@/utils/table-columns';
import { DEFAULT_TIMEZONE } from '@/utils/timezones';
import { FilterSelect } from '@/components/search-filters';
import { useListPage } from '@/hooks/useListPage';
import { EditFormSheet } from '@/components/EditFormModal';
import WorkflowScheduleRunsSheet from './WorkflowScheduleRunsSheet';

type ScheduleStatus = WorkflowSchedule['status'];

interface FormValues extends Record<string, unknown> {
  definitionId?: number | null;
  name?: string;
  cronExpression?: string;
  timezone?: string | null;
  initiatorId?: number | null;
  titleTemplate?: string | null;
  formDataJson?: string;
  status?: ScheduleStatus;
}

// CronBuilderPopover 内部使用 6 段（含秒）cron；定时发起存标准 5 段，故在边界转换
const toSixField = (expr: string) => {
  const e = (expr ?? '').trim();
  return e.split(/\s+/).length === 5 ? `0 ${e}` : e;
};
const toFiveField = (expr: string) => {
  const e = (expr ?? '').trim();
  const parts = e.split(/\s+/);
  return parts.length === 6 ? parts.slice(1).join(' ') : e;
};

function renderLastRunStatus(status: string | null, message: string | null) {
  if (!status) return null;
  const color = status === 'success' ? 'green' : status === 'fail' ? 'red' : 'grey';
  const label = status === 'success' ? '成功' : status === 'fail' ? '失败' : status;
  const tag = (
    <Tag color={color} size="small">
      {label}
    </Tag>
  );
  return message ? <Tooltip content={message}>{tag}</Tooltip> : tag;
}

export default function WorkflowSchedulesPage() {
  const { options: statusOptions } = useDictItems('common_status');
  const { hasPermission } = usePermission();

  const { sort, sortColumn, changeSort } = useServerTableSort(workflowScheduleSortFields, { urlKey: 'list' });
  const page = useListPage({
    urlKey: 'list',
    extraQuery: sort,
    contract: workflowScheduleContract,
    useList: useWorkflowScheduleList,
  });
  const { tableProps } = page;

  const definitionsQuery = usePublishedWorkflowDefinitions();
  const usersQuery = useAllUsers();

  const [cronExprValue, setCronExprValue] = useState('');
  // 弹窗内当前选中的流程：用于拉取定义详情，提示可预填的表单字段
  const [modalDefinitionId, setModalDefinitionId] = useState<number | null>(null);
  const definitionDetailQuery = useWorkflowDefinitionDetail(modalDefinitionId);
  const saveMutation = useSaveWorkflowSchedule();
  const deleteMutation = useDeleteWorkflowSchedules();
  const runMutation = useRunWorkflowSchedule();
  const [runsSchedule, setRunsSchedule] = useState<WorkflowSchedule | null>(null);
  const canCreate = hasPermission('workflow:schedule:create');
  const canEdit = hasPermission('workflow:schedule:edit');
  const canDelete = hasPermission('workflow:schedule:delete');

  const definitionOptions = useMemo(
    () => (definitionsQuery.data ?? []).map((item) => ({ value: item.id, label: item.name })),
    [definitionsQuery.data],
  );
  const userOptions = useMemo(() => toUserOptions(usersQuery.data ?? []), [usersQuery.data]);

  const scheduleModal = useEditModal<WorkflowSchedule, FormValues, Record<string, unknown>>({
    save: saveMutation,
    defaults: {
      definitionId: null,
      name: '',
      cronExpression: '',
      timezone: null,
      initiatorId: null,
      titleTemplate: '',
      formDataJson: '',
      status: 'enabled',
    },
    toValues: (row) => ({
      definitionId: row.definitionId,
      name: row.name,
      cronExpression: row.cronExpression,
      timezone: row.timezone ?? null,
      initiatorId: row.initiatorId,
      titleTemplate: row.titleTemplate ?? '',
      formDataJson: row.formData && Object.keys(row.formData).length ? JSON.stringify(row.formData, null, 2) : '',
      status: row.status,
    }),
    beforeSave: (values) => {
      let formData: Record<string, unknown> | null = null;
      const json = typeof values.formDataJson === 'string' ? values.formDataJson.trim() : '';
      if (json) {
        try {
          const parsed: unknown = JSON.parse(json);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            Toast.error('表单数据必须是 JSON 对象');
            abortSubmit('validation');
          }
          formData = parsed as Record<string, unknown>;
        } catch {
          Toast.error('表单数据不是合法的 JSON');
          abortSubmit('validation');
        }
      }
      return {
        definitionId: Number(values.definitionId),
        name: String(values.name ?? '').trim(),
        cronExpression: String(values.cronExpression ?? '').trim(),
        timezone: typeof values.timezone === 'string' && values.timezone.trim() ? values.timezone.trim() : null,
        initiatorId: Number(values.initiatorId),
        titleTemplate:
          typeof values.titleTemplate === 'string' && values.titleTemplate.trim() ? values.titleTemplate.trim() : null,
        formData,
        status: values.status ?? 'enabled',
      };
    },
    successMessage: ({ isEdit }) => (isEdit ? '更新成功' : '创建成功'),
    labelWidth: 110,
  });
  const editing = scheduleModal.editing;

  const openCreate = () => {
    setCronExprValue('');
    setModalDefinitionId(null);
    scheduleModal.openCreate();
  };
  const openEdit = (row: WorkflowSchedule) => {
    setCronExprValue(row.cronExpression ?? '');
    setModalDefinitionId(row.definitionId);
    scheduleModal.openEdit(row);
  };

  const handleRunOnce = async (row: WorkflowSchedule) => {
    const queued = await runMutation.mutateAsync({ params: { id: row.id } });
    setRunsSchedule(queued);
    Toast.success('已加入执行队列');
  };

  const operationColumn = useCrudOperationColumn<WorkflowSchedule>({
    edit: openEdit,
    remove: deleteMutation,
    allow: { edit: canEdit, remove: canDelete },
    title: '确定要删除该定时发起规则吗？',
    successMessage: '已删除',
    extraBetween: (record) => [
      { key: 'runs', label: '执行记录', onClick: () => setRunsSchedule(record) },
      {
        key: 'run-once',
        label: '立即执行',
        hidden: !canEdit,
        loading: runMutation.isPending && runMutation.variables?.params.id === record.id,
        disabled: runMutation.isPending,
        onClick: () => handleRunOnce(record),
      },
    ],
    width: 300,
    desktopInlineKeys: ['edit', 'runs', 'run-once', 'delete'],
  });

  const columns: ColumnProps<WorkflowSchedule>[] = [
    {
      title: '规则名称',
      dataIndex: 'name',
      minWidth: 240,
      ellipsis: { showTitle: true },
    },
    {
      title: '流程',
      dataIndex: 'definitionName',
      width: 230,
      ellipsis: { showTitle: true },
      render: (_value: unknown, record) => record.definitionName ?? `#${record.definitionId}`,
    },
    {
      title: '发起人',
      dataIndex: 'initiatorName',
      width: 190,
      ellipsis: { showTitle: true },
      render: (_value: unknown, record) => record.initiatorName ?? `#${record.initiatorId}`,
    },
    {
      title: 'Cron 表达式',
      dataIndex: 'cronExpression',
      width: 240,
      ellipsis: { showTitle: false },
      // 表达式与可选时区标签固定同一行：超长时表达式末尾省略，标签不换行下移
      render: (value: string, record) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, maxWidth: '100%' }}>
          <code
            style={{
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontFamily: 'var(--semi-font-family-monospace), monospace',
            }}
          >
            {value}
          </code>
          {record.timezone && record.timezone !== DEFAULT_TIMEZONE ? (
            <Tag size="small" color="blue" style={{ flexShrink: 0 }}>
              {record.timezone}
            </Tag>
          ) : null}
        </span>
      ),
    },
    { ...dateTimeColumn('下次执行', 'nextRunAt'), ...sortColumn('nextRunAt') },
    {
      title: '最近执行',
      dataIndex: 'lastRunAt',
      ...sortColumn('lastRunAt'),
      width: 220,
      render: (_value: string | null, record) => (
        <Space spacing={6}>
          <span>
            <DateTimeText value={record.lastRunAt} />
          </span>
          {renderLastRunStatus(record.lastRunStatus, record.lastRunMessage)}
        </Space>
      ),
    },
    enabledStatusColumn({ width: 90 }),
    operationColumn,
  ];

  return (
    <div className="page-container">
      <ListSearchToolbar
        page={page}
        filters={['definitionId', 'status']}
        overrides={{
          definitionId: (p) => (
            <FilterSelect
              placeholder="全部流程"
              items={definitionOptions}
              {...p.bind('definitionId')}
              width={220}
              filter
            />
          ),
        }}
        create={canCreate ? <CreateButton onClick={openCreate} /> : null}
        filterTitle="定时规则筛选"
      />

      <ConfigurableTable<WorkflowSchedule>
        columns={columns}
        onChange={(change) => changeSort(change, page.resetPage)}
        {...tableProps}
      />

      <EditFormSheet
        modal={scheduleModal}
        title={editing ? '编辑定时发起规则' : '新建定时发起规则'}
        okText={editing ? '保存' : '创建'}
        width={680}
        formProps={{
          onValueChange: (v) => {
            if (typeof v.cronExpression === 'string') setCronExprValue(v.cronExpression);
            const defId = typeof v.definitionId === 'number' ? v.definitionId : null;
            setModalDefinitionId((prev) => (prev === defId ? prev : defId));
          },
        }}
      >
        <Form.Select
          field="definitionId"
          label="流程"
          style={{ width: '100%' }}
          optionList={definitionOptions}
          filter
          rules={[{ required: true, message: '请选择流程' }]}
        />
        <Form.Input
          field="name"
          label="规则名称"
          maxLength={64}
          rules={[{ required: true, message: '请输入规则名称' }]}
        />
        <Form.Input
          field="cronExpression"
          label="Cron 表达式"
          maxLength={64}
          rules={[
            { required: true, message: '请输入 Cron 表达式' },
            {
              validator: (_rule, value) => workflowScheduleCronSchema.safeParse(value).success,
              message: '仅支持标准 5 段 Cron，不支持秒级周期',
            },
          ]}
          extraText="标准 5 段 cron，按下方时区解释，例：0 9 * * 1 表示每周一 9:00"
          addonAfter={
            <CronBuilderPopover
              value={toSixField(cronExprValue)}
              onApply={(expr) => {
                const five = toFiveField(expr);
                scheduleModal.formApi.current?.setValue('cronExpression', five);
                setCronExprValue(five);
              }}
            />
          }
        />
        <FormTimezoneSelect required={false} extraText="Cron 按该 IANA 时区计算触发时间；留空使用系统业务时区" />
        <Form.Select
          field="initiatorId"
          label="发起人"
          style={{ width: '100%' }}
          optionList={userOptions}
          filter
          rules={[{ required: true, message: '请选择发起人' }]}
        />
        <Form.Input
          field="titleTemplate"
          label="标题模板"
          maxLength={255}
          extraText="支持 {{date}} {{datetime}} 占位，留空用规则名"
        />
        <FormJsonEditor
          field="formDataJson"
          height={180}
          label="表单数据"
          extraText={(() => {
            const def = definitionDetailQuery.data;
            if (!def) return '发起时作为实例表单数据；含必填字段或条件分支的流程建议预填，否则实例将以空表单发起';
            const fields =
              def.formType === 'designer'
                ? (def.formFields ?? []).map((f) => `${f.key}（${f.label}${f.required ? '，必填' : ''}）`)
                : (def.customForm?.variables ?? []).map((v) => `${v.key}（${v.label}）`);
            return fields.length ? (
              <Typography.Text type="tertiary" size="small">
                可用字段：{fields.join('、')}
              </Typography.Text>
            ) : (
              '该流程未声明表单字段'
            );
          })()}
        />
        <Form.Select
          field="status"
          label="状态"
          style={{ width: '100%' }}
          optionList={statusOptions}
          rules={[{ required: true, message: '请选择状态' }]}
        />
      </EditFormSheet>
      {runsSchedule && (
        <WorkflowScheduleRunsSheet
          key={runsSchedule.id}
          schedule={runsSchedule}
          onClose={() => setRunsSchedule(null)}
        />
      )}
    </div>
  );
}
