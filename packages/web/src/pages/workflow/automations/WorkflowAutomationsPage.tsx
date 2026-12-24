import { workflowAutomationSortFields, workflowAutomationRunSortFields } from '@zenith/shared/workflow';
import { useDictItems } from '@/hooks/useDictItems';
import { JsonEditor } from '@/components/JsonEditor';
/**
 * 工作流流程级自动化规则管理页面
 *
 * 配置流程发起、结束（通过/驳回/撤回）后自动触发的副作用：
 *   - 自动发起另一个流程
 *   - 自动发送站内信
 *   - Webhook 回调 / 回写表单字段
 */
import { useEffect, useMemo, useState } from 'react';
import {
  Button,
  Col,
  Divider,
  Empty,
  Form,
  Input,
  Modal,
  Row,
  Select,
  SideSheet,
  Space,
  Spin,
  Tag,
  TextArea,
  Toast,
  Tooltip,
  Typography,
} from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import type { TagColor } from '@douyinfe/semi-ui/lib/es/tag/interface';
import { Plus, Trash2 } from 'lucide-react';
import {
  WORKFLOW_AUTOMATION_TRIGGER_LABELS,
  WORKFLOW_AUTOMATION_TRIGGER_OPTIONS,
  type WorkflowAutomation,
  type WorkflowAutomationAction,
  type WorkflowAutomationRun,
  type WorkflowAutomationTrigger,
  type WorkflowDefinition,
  workflowAutomationContract,
} from '@zenith/shared/workflow';
import { isPlainObject } from '@zenith/shared/core';
import ConfigurableTable from '@/components/ConfigurableTable';
import { usePermission } from '@/hooks/usePermission';
import { useWorkflowDefinitionList } from '@/hooks/queries/workflow-definitions';
import { usePagination } from '@/hooks/usePagination';
import {
  useDeleteWorkflowAutomations,
  useSaveWorkflowAutomation,
  useWorkflowAutomationDetail,
  useWorkflowAutomationList,
  useWorkflowAutomationRunList,
  useRetryWorkflowAutomationRun,
} from '@/hooks/queries/workflow-automations';
import { CreateButton } from '@/components/toolbar-controls';
import { ListSearchToolbar, listTableProps, useCrudOperationColumn } from '@/components/list-page';
import { useEditModal } from '@/hooks/useEditModal';
import {
  useServerTableSort,
  EMPTY_PLACEHOLDER,
  dateTimeColumn,
  enabledStatusColumn,
  renderEllipsis,
} from '@/utils/table-columns';
import { abortSubmit } from '@/lib/abort-submit';
import { FilterSelect } from '@/components/search-filters';
import ModalFooter from '@/components/ModalFooter';
import WorkflowInstanceCell from '@/components/workflow/WorkflowInstanceCell';
import WorkflowInstanceDetailSheet from '@/components/workflow/WorkflowInstanceDetailSheet';

import { useListPage } from '@/hooks/useListPage';

const TRIGGER_COLORS: Record<WorkflowAutomationTrigger, TagColor> = {
  created: 'blue',
  approved: 'green',
  rejected: 'red',
  withdrawn: 'orange',
};

type ActionType = WorkflowAutomationAction['type'];

const ACTION_TYPE_OPTIONS: Array<{ value: ActionType; label: string }> = [
  { value: 'startWorkflow', label: '发起流程' },
  { value: 'sendMessage', label: '发送站内信' },
  { value: 'webhook', label: 'Webhook 回调' },
  { value: 'updateField', label: '回写字段' },
];

const ACTION_TYPE_META: Record<ActionType, { label: string; color: TagColor }> = {
  startWorkflow: { label: '发起流程', color: 'blue' },
  sendMessage: { label: '发送站内信', color: 'purple' },
  webhook: { label: 'Webhook 回调', color: 'cyan' },
  updateField: { label: '回写字段', color: 'green' },
};

interface ActionDraft {
  type: ActionType;
  definitionId?: number;
  titleTemplate?: string;
  formMappingJson?: string;
  // sendMessage
  title?: string;
  content?: string;
  messageType?: 'info' | 'success' | 'warning' | 'error';
  recipientsKind?: 'initiator' | 'users';
  recipientUserIds?: string;
  buttonsJson?: string;
  // webhook
  url?: string;
  method?: 'GET' | 'POST' | 'PUT';
  headersJson?: string;
  bodyTemplate?: string;
  // updateField
  fieldsJson?: string;
}

interface FormValues {
  definitionId: number | null;
  name: string;
  trigger: WorkflowAutomationTrigger;
  status: 'enabled' | 'disabled';
  sort: number;
  actions: ActionDraft[];
}

function createDefaultActionDraft(type: ActionType): ActionDraft {
  switch (type) {
    case 'startWorkflow':
      return { type, titleTemplate: '', formMappingJson: '' };
    case 'sendMessage':
      return {
        type,
        title: '',
        content: '',
        messageType: 'info',
        recipientsKind: 'initiator',
        recipientUserIds: '',
        buttonsJson: '',
      };
    case 'webhook':
      return { type, url: '', method: 'POST', headersJson: '', bodyTemplate: '' };
    case 'updateField':
      return { type, fieldsJson: '' };
    default:
      return { type };
  }
}

type JsonRecordParseResult = { ok: true; value: Record<string, string> } | { ok: false; message: string };

const RUN_STATUS_META: Record<WorkflowAutomationRun['status'], { label: string; color: TagColor }> = {
  pending: { label: '待执行', color: 'blue' },
  running: { label: '执行中', color: 'blue' },
  paused: { label: '已暂停', color: 'grey' },
  succeeded: { label: '成功', color: 'green' },
  failed: { label: '失败', color: 'red' },
  dead: { label: '死信', color: 'red' },
  canceled: { label: '已取消', color: 'grey' },
};

/** 单条规则的动作执行记录抽屉 */
function AutomationRunsSheet({ rule, onClose }: { rule: WorkflowAutomation | null; onClose: () => void }) {
  const { sort, sortColumn, changeSort } = useServerTableSort(workflowAutomationRunSortFields);
  const { page, pageSize, buildPagination, resetPage } = usePagination(20);
  const runsQuery = useWorkflowAutomationRunList({ ruleId: rule?.id, page, pageSize, ...sort }, !!rule);
  const total = runsQuery.data?.total ?? 0;
  const retry = useRetryWorkflowAutomationRun();
  const { hasPermission } = usePermission();
  const [targetInstanceId, setTargetInstanceId] = useState<number | null>(null);

  const columns: ColumnProps<WorkflowAutomationRun>[] = [
    { ...dateTimeColumn('时间', 'createdAt'), ...sortColumn('createdAt') },
    {
      title: '触发实例',
      dataIndex: 'instanceTitle',
      width: 200,
      render: (_v, r) =>
        r.instanceTitle
          ? renderEllipsis(`#${r.instanceId} ${r.instanceTitle}`)
          : r.instanceId
            ? `#${r.instanceId}`
            : EMPTY_PLACEHOLDER,
    },
    {
      title: '触发时机',
      dataIndex: 'trigger',
      width: 100,
      render: (v: WorkflowAutomationTrigger) => {
        const color = TRIGGER_COLORS[v];
        return color ? (
          <Tag color={color} size="small">
            {WORKFLOW_AUTOMATION_TRIGGER_LABELS[v]}
          </Tag>
        ) : (
          v
        );
      },
    },
    {
      title: '动作',
      dataIndex: 'actionType',
      width: 130,
      render: (v: WorkflowAutomationRun['actionType'], r) => {
        const meta = ACTION_TYPE_META[v as ActionType];
        return <Tag color={meta?.color} size="small">{`${r.actionIndex + 1}. ${meta?.label ?? v}`}</Tag>;
      },
    },
    {
      title: '目标审批单',
      dataIndex: 'targetInstanceId',
      width: 220,
      render: (_v, r) => (
        <WorkflowInstanceCell instanceId={r.targetInstanceId} title={r.targetTitle} onOpen={setTargetInstanceId} />
      ),
    },
    {
      title: '结果',
      dataIndex: 'status',
      width: 90,
      render: (v: WorkflowAutomationRun['status'], r) => {
        const meta = RUN_STATUS_META[v];
        const label = r.externalOutcomeUncertain
          ? '结果待确认'
          : v === 'pending' && r.attempts > 0
            ? '等待重试'
            : meta.label;
        const tag = (
          <Tag color={meta.color} size="small">
            {label}
          </Tag>
        );
        return r.error ? <Tooltip content={r.error}>{tag}</Tooltip> : tag;
      },
    },
    { title: '尝试', dataIndex: 'attempts', width: 80, render: (v: number, r) => `${v}/${r.maxAttempts}` },
    dateTimeColumn('下次重试', 'nextRetryAt'),
    {
      title: '耗时',
      dataIndex: 'durationMs',
      width: 80,
      render: (v: number | null) => (v == null ? EMPTY_PLACEHOLDER : v < 1000 ? `${v}ms` : `${(v / 1000).toFixed(1)}s`),
    },
    {
      title: '操作',
      width: 90,
      render: (_v, r) =>
        r.canRetry && hasPermission('workflow:definition:edit') ? (
          <Button
            theme="borderless"
            size="small"
            loading={retry.isPending && retry.variables?.params.id === r.id}
            onClick={() =>
              Modal.confirm({
                title: '重试这个自动化动作？',
                content: '使用本次事件冻结的配置与输入。已成功的其他动作不会重新执行。',
                onOk: async () => {
                  await retry.mutateAsync({ params: { id: r.id } });
                  Toast.success('已提交动作重试');
                },
              })
            }
          >
            重试
          </Button>
        ) : null,
    },
  ];

  return (
    <SideSheet
      title={rule ? `执行记录 · ${rule.name}` : '执行记录'}
      visible={!!rule}
      onCancel={() => {
        setTargetInstanceId(null);
        onClose();
      }}
      width={1040}
      closeOnEsc
    >
      {total === 0 && !runsQuery.isFetching ? (
        <Empty description="暂无执行记录，规则触发后会在这里留痕" style={{ marginTop: 80 }} />
      ) : (
        <ConfigurableTable<WorkflowAutomationRun>
          columns={columns}
          onChange={(change) => changeSort(change, resetPage)}
          {...listTableProps(runsQuery, { pagination: buildPagination, loadingMode: 'initial' })}
        />
      )}
      <WorkflowInstanceDetailSheet
        instanceId={targetInstanceId}
        visible={targetInstanceId !== null}
        onClose={() => setTargetInstanceId(null)}
      />
    </SideSheet>
  );
}

function parseJsonStringRecord(json: string): JsonRecordParseResult {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!isPlainObject(parsed)) {
      return { ok: false, message: '请输入合法的 JSON 对象' };
    }
    const entries = Object.entries(parsed);
    if (entries.some(([key, value]) => !key.trim() || typeof value !== 'string')) {
      return { ok: false, message: '请输入合法的 JSON 对象' };
    }
    return { ok: true, value: Object.fromEntries(entries) as Record<string, string> };
  } catch {
    return { ok: false, message: '请输入合法的 JSON 对象' };
  }
}

function actionToDraft(a: WorkflowAutomationAction): ActionDraft {
  if (a.type === 'startWorkflow') {
    return {
      type: 'startWorkflow',
      definitionId: a.definitionId,
      titleTemplate: a.titleTemplate ?? '',
      formMappingJson: a.formMapping ? JSON.stringify(a.formMapping, null, 2) : '',
    };
  }
  if (a.type === 'webhook') {
    return {
      type: 'webhook',
      url: a.url,
      method: a.method ?? 'POST',
      headersJson: a.headers ? JSON.stringify(a.headers, null, 2) : '',
      bodyTemplate: a.bodyTemplate ?? '',
    };
  }
  if (a.type === 'updateField') {
    return {
      type: 'updateField',
      fieldsJson: JSON.stringify(a.fields, null, 2),
    };
  }
  const recipientsKind = a.recipients === 'initiator' || a.recipients == null ? 'initiator' : 'users';
  const userIds =
    recipientsKind === 'users' && a.recipients && typeof a.recipients === 'object'
      ? a.recipients.userIds.join(',')
      : '';
  return {
    type: 'sendMessage',
    title: a.title,
    content: a.content,
    messageType: a.messageType ?? 'info',
    recipientsKind,
    recipientUserIds: userIds,
    buttonsJson: a.buttons ? JSON.stringify(a.buttons, null, 2) : '',
  };
}

function draftToAction(d: ActionDraft): WorkflowAutomationAction | { __error: string } {
  if (d.type === 'startWorkflow') {
    if (!d.definitionId) return { __error: '动作「发起流程」缺少目标流程' };
    let formMapping: Record<string, string> | undefined;
    if (d.formMappingJson?.trim()) {
      const parsed = parseJsonStringRecord(d.formMappingJson);
      if (!parsed.ok) return { __error: parsed.message };
      formMapping = parsed.value;
    }
    return {
      type: 'startWorkflow',
      definitionId: d.definitionId,
      ...(d.titleTemplate ? { titleTemplate: d.titleTemplate } : {}),
      ...(formMapping ? { formMapping } : {}),
    };
  }
  if (d.type === 'sendMessage') {
    if (!d.title?.trim()) return { __error: '动作「站内信」标题不能为空' };
    if (!d.content?.trim()) return { __error: '动作「站内信」内容不能为空' };
    let buttons: Array<{ text: string; url: string }> | undefined;
    if (d.buttonsJson?.trim()) {
      try {
        const parsed: unknown = JSON.parse(d.buttonsJson);
        if (!Array.isArray(parsed) || parsed.some((item) => !isPlainObject(item))) {
          return { __error: '按钮配置必须是合法 JSON 数组' };
        }
        buttons = parsed as Array<{ text: string; url: string }>;
      } catch {
        return { __error: '按钮配置必须是合法 JSON 数组' };
      }
    }
    const recipients =
      d.recipientsKind === 'users'
        ? {
            userIds: (d.recipientUserIds ?? '')
              .split(',')
              .map((s) => Number(s.trim()))
              .filter((n) => Number.isFinite(n) && n > 0),
          }
        : 'initiator';
    if (typeof recipients === 'object' && recipients.userIds.length === 0) {
      return { __error: '动作「站内信」自定义收件人不能为空' };
    }
    return {
      type: 'sendMessage',
      title: d.title,
      content: d.content,
      messageType: d.messageType ?? 'info',
      recipients,
      ...(buttons?.length ? { buttons } : {}),
    };
  }
  if (d.type === 'webhook') {
    if (!d.url?.trim()) return { __error: '动作「Webhook 回调」URL 不能为空' };
    let headers: Record<string, string> | undefined;
    if (d.headersJson?.trim()) {
      const parsed = parseJsonStringRecord(d.headersJson);
      if (!parsed.ok) return { __error: parsed.message };
      headers = parsed.value;
    }
    return {
      type: 'webhook',
      url: d.url.trim(),
      method: d.method ?? 'POST',
      ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
      ...(d.bodyTemplate?.trim() ? { bodyTemplate: d.bodyTemplate } : {}),
    };
  }
  if (d.type === 'updateField') {
    if (!d.fieldsJson?.trim()) return { __error: '动作「回写字段」字段配置不能为空' };
    const fields = parseJsonStringRecord(d.fieldsJson);
    if (!fields.ok) return { __error: fields.message };
    if (Object.keys(fields.value).length === 0) return { __error: '动作「回写字段」字段配置不能为空' };
    return { type: 'updateField', fields: fields.value };
  }
  return { __error: '未知动作类型' };
}

export default function WorkflowAutomationsPage() {
  const { options: statusOptions } = useDictItems('common_status');
  const { hasPermission } = usePermission();
  const canEditAutomation = hasPermission('workflow:definition:edit');
  const { sort, sortColumn, changeSort } = useServerTableSort(workflowAutomationSortFields, { urlKey: 'list' });
  const listPage = useListPage({
    urlKey: 'list',
    extraQuery: sort,
    contract: workflowAutomationContract,
    useList: useWorkflowAutomationList,
  });
  const { tableProps } = listPage;

  const definitionsQuery = useWorkflowDefinitionList({ page: 1, pageSize: 200 });
  const defs: WorkflowDefinition[] = useMemo(() => definitionsQuery.data?.list ?? [], [definitionsQuery.data]);

  const [actions, setActions] = useState<ActionDraft[]>([]);
  const [runsRule, setRunsRule] = useState<WorkflowAutomation | null>(null);
  const saveMutation = useSaveWorkflowAutomation();
  const deleteMutation = useDeleteWorkflowAutomations();

  const addAction = (type: ActionDraft['type']) => {
    setActions((prev) => [...prev, createDefaultActionDraft(type)]);
  };

  const removeAction = (idx: number) => {
    setActions((prev) => prev.filter((_, i) => i !== idx));
  };

  const changeActionType = (idx: number, type: ActionType) => {
    setActions((prev) => prev.map((a, i) => (i === idx ? (a.type === type ? a : createDefaultActionDraft(type)) : a)));
  };

  const patchAction = (idx: number, patch: Partial<ActionDraft>) => {
    setActions((prev) => prev.map((a, i) => (i === idx ? { ...a, ...patch } : a)));
  };

  const automationModal = useEditModal<WorkflowAutomation, FormValues, Record<string, unknown>>({
    entityName: '自动化规则',
    save: saveMutation,
    useDetail: useWorkflowAutomationDetail,
    defaults: { definitionId: null, name: '', trigger: 'approved', status: 'enabled', sort: 0, actions: [] },
    toValues: (row) => ({
      definitionId: row.definitionId,
      name: row.name,
      trigger: row.trigger,
      status: row.status,
      sort: row.sort,
      actions: [],
    }),
    beforeSave: (vals) => {
      const sourceActions = actions;
      if (sourceActions.length === 0) {
        Toast.error('至少配置一个动作');
        abortSubmit('validation');
      }
      if (sourceActions.length > 10) {
        Toast.error('最多配置 10 个动作');
        abortSubmit('validation');
      }
      const built: WorkflowAutomationAction[] = [];
      for (const d of sourceActions) {
        const r = draftToAction(d);
        if ('__error' in r) {
          Toast.error(r.__error);
          abortSubmit('validation');
        }
        built.push(r);
      }
      return {
        definitionId: vals.definitionId,
        name: vals.name,
        trigger: vals.trigger,
        status: vals.status,
        sort: vals.sort ?? 0,
        actions: built,
      };
    },
    successMessage: ({ isEdit }) => (isEdit ? '已更新' : '已创建'),
    labelWidth: 96,
  });
  useEffect(() => {
    if (!automationModal.visible) return;
    setActions((automationModal.editing?.actions ?? []).map(actionToDraft));
  }, [automationModal.visible, automationModal.editing]);

  const openCreate = () => {
    setActions([]);
    automationModal.openCreate();
  };

  const openEdit = (row: WorkflowAutomation) => {
    setActions(row.actions.map(actionToDraft));
    automationModal.openEdit(row);
  };

  // 所属流程只用于监听实例事件，业务系统主导流程同样可以配置自动化规则。
  const sourceDefOptions = useMemo(
    () => defs.filter((d) => d.status === 'published').map((d) => ({ value: d.id, label: d.name })),
    [defs],
  );
  // 动作直接发起新实例时，业务系统主导流程仍须通过业务模块发起。
  const startWorkflowDefOptions = useMemo(
    () =>
      defs
        .filter((d) => d.status === 'published' && d.formType !== 'external')
        .map((d) => ({ value: d.id, label: d.name })),
    [defs],
  );
  // 筛选器保留全量定义（含已停用/历史），保证老规则可以被筛出来
  const filterDefOptions = useMemo(() => defs.map((d) => ({ value: d.id, label: d.name })), [defs]);

  const operationColumn = useCrudOperationColumn<WorkflowAutomation>({
    edit: openEdit,
    remove: deleteMutation,
    allow: { edit: canEditAutomation, remove: canEditAutomation },
    title: '确定要删除该规则吗？',
    successMessage: '已删除',
    extra: (record) => [
      {
        key: 'runs',
        label: '执行记录',
        onClick: () => setRunsRule(record),
      },
    ],
    width: 240,
    desktopInlineKeys: ['runs', 'edit', 'delete'],
  });

  const columns: ColumnProps<WorkflowAutomation>[] = [
    { title: 'ID', dataIndex: 'id', width: 70 },
    // 所属流程 / 名称：单行省略（Semi 列级 ellipsis，悬停出原生 title），不换行撑高行高
    {
      title: '所属流程',
      dataIndex: 'definitionName',
      width: 290,
      ellipsis: { showTitle: true },
      render: (_v, r) => r.definitionName ?? `#${r.definitionId}`,
    },
    { title: '名称', dataIndex: 'name', ...sortColumn('name'), minWidth: 220, ellipsis: { showTitle: true } },
    {
      title: '触发时机',
      dataIndex: 'trigger',
      width: 110,
      render: (v: WorkflowAutomationTrigger) => {
        const color = TRIGGER_COLORS[v];
        return color ? <Tag color={color}>{WORKFLOW_AUTOMATION_TRIGGER_LABELS[v]}</Tag> : <Tag>{v}</Tag>;
      },
    },
    {
      title: '动作数',
      dataIndex: 'actions',
      width: 90,
      render: (v: WorkflowAutomationAction[]) => v?.length ?? 0,
    },
    { title: '排序', dataIndex: 'sort', width: 70 },
    { ...dateTimeColumn('更新时间', 'updatedAt'), ...sortColumn('updatedAt') },
    // 固定列必须连续贴在两端：状态若夹在中间，会被抽到右侧固定层，原位留下空洞，表头表体错位
    enabledStatusColumn({ width: 90 }),
    operationColumn,
  ];

  return (
    <div className="page-container">
      <ListSearchToolbar
        page={listPage}
        filters={['definitionId', 'trigger', 'status']}
        overrides={{
          definitionId: (p) => (
            <FilterSelect placeholder="全部所属流程" items={filterDefOptions} {...p.bind('definitionId')} width={220} />
          ),
        }}
        create={canEditAutomation ? <CreateButton onClick={openCreate} /> : null}
        filterTitle="自动化规则筛选"
      />

      <ConfigurableTable<WorkflowAutomation>
        columns={columns}
        onChange={(change) => changeSort(change, listPage.resetPage)}
        {...tableProps}
      />

      <SideSheet
        title={automationModal.modalProps.title}
        visible={automationModal.modalProps.visible}
        onCancel={automationModal.modalProps.onCancel}
        placement="right"
        width={780}
        closeOnEsc
        bodyStyle={{ paddingBottom: 16 }}
        footer={<ModalFooter {...automationModal.footerProps} okText={automationModal.isEdit ? '保存' : '创建'} />}
      >
        <Spin spinning={automationModal.detailLoading}>
          {/* oxlint-disable-next-line eslint-js/no-restricted-syntax -- 表单之后是独立维护的动作编辑区，属复合抽屉 */}
          <Form key={automationModal.formKey} {...automationModal.formProps}>
            <Row gutter={16}>
              <Col span={12}>
                <Form.Input
                  field="name"
                  label="规则名称"
                  maxLength={64}
                  rules={[{ required: true, message: '请输入规则名称' }]}
                />
              </Col>
              <Col span={12}>
                <Form.Select
                  field="definitionId"
                  label="所属流程"
                  filter
                  style={{ width: '100%' }}
                  rules={[{ required: true, message: '请选择所属流程' }]}
                  optionList={sourceDefOptions}
                />
              </Col>
            </Row>
            <Row gutter={16}>
              <Col span={12}>
                <Form.Select
                  field="trigger"
                  label="触发时机"
                  style={{ width: '100%' }}
                  rules={[{ required: true }]}
                  optionList={WORKFLOW_AUTOMATION_TRIGGER_OPTIONS}
                />
              </Col>
              <Col span={12}>
                <Form.Select field="status" label="状态" style={{ width: '100%' }} optionList={statusOptions} />
              </Col>
            </Row>
            <Row gutter={16}>
              <Col span={12}>
                <Form.InputNumber
                  field="sort"
                  label="排序"
                  style={{ width: '100%' }}
                  min={0}
                  max={9999}
                  helpText="越小越先执行"
                />
              </Col>
            </Row>
          </Form>

          <Typography.Title heading={6} style={{ marginTop: 16 }}>
            动作列表
          </Typography.Title>
          <Typography.Text type="tertiary" size="small">
            系统变量使用 <code>{'{{system.title}}'}</code>、<code>{'{{system.initiator}}'}</code>、
            <code>{'{{system.instanceId}}'}</code>、<code>{'{{system.status}}'}</code>；表单变量使用{' '}
            <code>{'{{formData.xxx}}'}</code>，支持点路径。
            <br />
            完整变量引用保留数值、布尔、列表和对象类型，嵌入文字时转换为文本；缺少变量会明确失败。
            <code>{'{{title}}'}</code> 等短名仅表示系统值。
            <br />
            每个动作由后台独立执行和重试，失败不阻断后继动作；配置与输入在触发时冻结，重复事件不会重复执行成功动作。结果和失败重试见「执行记录」。
          </Typography.Text>

          <div style={{ marginTop: 12 }}>
            {actions.map((a, idx) => (
              <div key={`${a.type}-${idx}`}>
                {/* 卡片壳已去掉，动作之间的边界交给分隔线；首条之前不加，避免与说明文字挤在一起。
                  Divider 的 margin 是单值，同时作用于上下（写 "16px 0" 会被浏览器当成非法值丢弃） */}
                {idx > 0 && <Divider margin={16} />}
                <Space style={{ width: '100%', justifyContent: 'space-between', marginBottom: 8 }}>
                  <Space>
                    <Tag color={ACTION_TYPE_META[a.type].color}>{ACTION_TYPE_META[a.type].label}</Tag>
                    <Select
                      value={a.type}
                      onChange={(v) => changeActionType(idx, v as ActionType)}
                      optionList={ACTION_TYPE_OPTIONS}
                      style={{ width: 150 }}
                      size="small"
                    />
                  </Space>
                  <Button
                    size="small"
                    theme="borderless"
                    type="danger"
                    icon={<Trash2 size={14} />}
                    onClick={() => removeAction(idx)}
                  />
                </Space>

                {a.type === 'startWorkflow' ? (
                  <Space vertical align="start" style={{ width: '100%' }}>
                    <Select
                      placeholder="目标流程"
                      value={a.definitionId}
                      onChange={(v) => patchAction(idx, { definitionId: v as number })}
                      optionList={startWorkflowDefOptions}
                      filter
                      style={{ width: '100%' }}
                    />
                    <Input
                      placeholder="标题模板（可选）例：{{initiator}} 后续审批"
                      value={a.titleTemplate ?? ''}
                      onChange={(v) => patchAction(idx, { titleTemplate: v })}
                    />
                    <Typography.Text type="tertiary" size="small">
                      表单映射（可选，JSON 对象）
                    </Typography.Text>
                    <JsonEditor
                      aria-label="表单映射 JSON"
                      value={a.formMappingJson ?? ''}
                      onChange={(v: string) => patchAction(idx, { formMappingJson: v })}
                      height={130}
                    />
                  </Space>
                ) : a.type === 'sendMessage' ? (
                  <Space vertical align="start" style={{ width: '100%' }}>
                    <Input
                      placeholder="标题（支持模板变量）"
                      value={a.title ?? ''}
                      onChange={(v) => patchAction(idx, { title: v })}
                    />
                    <TextArea
                      placeholder="内容（支持模板变量）"
                      value={a.content ?? ''}
                      onChange={(v: string) => patchAction(idx, { content: v })}
                      autosize={{ minRows: 2, maxRows: 6 }}
                    />
                    <Select
                      value={a.messageType ?? 'info'}
                      onChange={(v) => patchAction(idx, { messageType: v as ActionDraft['messageType'] })}
                      style={{ width: 160 }}
                      optionList={[
                        { value: 'info', label: '消息（普通）' },
                        { value: 'success', label: '消息（成功）' },
                        { value: 'warning', label: '消息（警告）' },
                        { value: 'error', label: '消息（错误）' },
                      ]}
                    />
                    <Select
                      value={a.recipientsKind ?? 'initiator'}
                      onChange={(v) => patchAction(idx, { recipientsKind: v as 'initiator' | 'users' })}
                      style={{ width: 200 }}
                      optionList={[
                        { value: 'initiator', label: '发起人' },
                        { value: 'users', label: '指定用户（多个用逗号分隔 ID）' },
                      ]}
                    />
                    {a.recipientsKind === 'users' && (
                      <Input
                        placeholder="用户 ID 列表，例：1,2,3"
                        value={a.recipientUserIds ?? ''}
                        onChange={(v) => patchAction(idx, { recipientUserIds: v })}
                      />
                    )}
                    <Typography.Text type="tertiary" size="small">
                      按钮配置（可选，JSON 数组）
                    </Typography.Text>
                    <JsonEditor
                      aria-label="按钮配置 JSON"
                      value={a.buttonsJson ?? ''}
                      onChange={(v: string) => patchAction(idx, { buttonsJson: v })}
                      height={120}
                    />
                  </Space>
                ) : a.type === 'webhook' ? (
                  <Space vertical align="start" style={{ width: '100%' }}>
                    <Input
                      placeholder="Webhook URL（必填）"
                      value={a.url ?? ''}
                      onChange={(v) => patchAction(idx, { url: v })}
                    />
                    <Select
                      value={a.method ?? 'POST'}
                      onChange={(v) => patchAction(idx, { method: v as ActionDraft['method'] })}
                      style={{ width: 160 }}
                      optionList={[
                        { value: 'GET', label: 'GET' },
                        { value: 'POST', label: 'POST' },
                        { value: 'PUT', label: 'PUT' },
                      ]}
                    />
                    <Typography.Text type="tertiary" size="small">
                      请求头（可选，JSON 对象）
                    </Typography.Text>
                    <JsonEditor
                      aria-label="请求头 JSON"
                      value={a.headersJson ?? ''}
                      onChange={(v: string) => patchAction(idx, { headersJson: v })}
                      height={120}
                    />
                    <TextArea
                      placeholder={
                        '请求体模板（可选，JSON 或纯文本）\n例：{\n  "amount": "{{formData.amount}}",\n  "title": "{{system.title}}"\n}\nJSON 中的完整变量字符串会保留原类型'
                      }
                      value={a.bodyTemplate ?? ''}
                      onChange={(v: string) => patchAction(idx, { bodyTemplate: v })}
                      autosize={{ minRows: 2, maxRows: 6 }}
                    />
                  </Space>
                ) : (
                  <Space vertical align="start" style={{ width: '100%' }}>
                    <Typography.Text type="tertiary" size="small">
                      回写字段（必填，JSON 对象）
                    </Typography.Text>
                    <JsonEditor
                      aria-label="回写字段 JSON"
                      value={a.fieldsJson ?? ''}
                      onChange={(v: string) => patchAction(idx, { fieldsJson: v })}
                      height={140}
                    />
                  </Space>
                )}
              </div>
            ))}
          </div>

          <Space style={{ marginTop: 16 }}>
            <Button icon={<Plus size={14} />} onClick={() => addAction('startWorkflow')}>
              添加「发起流程」
            </Button>
            <Button icon={<Plus size={14} />} onClick={() => addAction('sendMessage')}>
              添加「站内信」
            </Button>
            <Button icon={<Plus size={14} />} onClick={() => addAction('webhook')}>
              添加「Webhook」
            </Button>
            <Button icon={<Plus size={14} />} onClick={() => addAction('updateField')}>
              添加「回写字段」
            </Button>
          </Space>
        </Spin>
      </SideSheet>

      {runsRule && <AutomationRunsSheet key={runsRule.id} rule={runsRule} onClose={() => setRunsRule(null)} />}
    </div>
  );
}
