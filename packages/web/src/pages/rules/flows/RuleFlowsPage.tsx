import { decisionFlowSortFields } from '@zenith/shared/rules';
import { JsonEditor } from '@/components/JsonEditor';
import { useState } from 'react';
import { ListSearchToolbar, useCrudOperationColumn } from '@/components/list-page';
import { Button, Form, Input, List, Modal, Select, SideSheet, Space, Tag, Toast, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react';
import {
  decisionFlowContract,
  type RuleDecisionFlow,
  type RuleFlowEvaluateResult,
  type RuleFlowStep,
} from '@zenith/shared/rules';
import {
  useServerTableSort,
  EMPTY_PLACEHOLDER,
  createdAtColumn,
  overflowTagColumn,
  renderEllipsis,
} from '@/utils/table-columns';
import { AppModal } from '@/components/AppModal';
import ConfigurableTable from '@/components/ConfigurableTable';
import { usePermission } from '@/hooks/usePermission';
import { useWorkflowDesignerDecisionRefOptions } from '@/hooks/queries/workflow-designer';
import {
  type RuleFlowSaveValues,
  useDeleteRuleFlow,
  usePublishRuleFlow,
  useRollbackRuleFlow,
  useRuleFlowList,
  useRuleFlowVersions,
  useSaveRuleFlow,
  useTestRuleFlow,
  useToggleRuleFlow,
} from '@/hooks/queries/rules';
import { PUBLISHABLE_STATUS_META as STATUS } from '@/lib/publishable-status';
import { CreateButton } from '@/components/toolbar-controls';
import { useEditModal } from '@/hooks/useEditModal';
import { JsonBlock } from '@/components/JsonBlock';
import { abortSubmit } from '@/lib/abort-submit';
import { RuleVersionHistorySheet } from '../components/RuleVersionHistorySheet';
import { useListPage } from '@/hooks/useListPage';

const { Text } = Typography;

let sid = 0;
const newStepId = () => `s${Date.now()}_${sid++}`;

const DEFAULT_TEST_INPUT = '{\n  "form": {}\n}';

/** 规则中心 · 决策流：多决策表顺序编排（前序输出并入 scope 供后续步骤引用） */
export default function RuleFlowsPage() {
  const { hasPermission } = usePermission();
  const canCreate = hasPermission('rule:flow:create');
  const canEdit = hasPermission('rule:flow:update');
  const canDelete = hasPermission('rule:flow:delete');
  const canPublish = hasPermission('rule:flow:publish');
  const { sort, sortColumn, changeSort } = useServerTableSort(decisionFlowSortFields, { urlKey: 'list' });
  const page = useListPage({
    urlKey: 'list',
    extraQuery: sort,
    contract: decisionFlowContract,
    useList: useRuleFlowList,
  });
  const { tableProps } = page;

  const [steps, setSteps] = useState<RuleFlowStep[]>([]);
  const [testRow, setTestRow] = useState<RuleDecisionFlow | null>(null);
  const [testInput, setTestInput] = useState(DEFAULT_TEST_INPUT);
  const [testResult, setTestResult] = useState<RuleFlowEvaluateResult | null>(null);
  const [versionsRow, setVersionsRow] = useState<RuleDecisionFlow | null>(null);

  const saveMutation = useSaveRuleFlow();
  const publishMutation = usePublishRuleFlow();
  const toggleMutation = useToggleRuleFlow();
  const deleteMutation = useDeleteRuleFlow();
  const testMutation = useTestRuleFlow();
  const versionsQuery = useRuleFlowVersions(versionsRow?.id, !!versionsRow);
  const rollbackMutation = useRollbackRuleFlow();
  const modal = useEditModal<RuleDecisionFlow, Partial<RuleDecisionFlow>, RuleFlowSaveValues>({
    entityName: '决策流',
    save: saveMutation,
    defaults: {},
    toValues: (record) => ({ key: record.key, name: record.name, description: record.description }),
    beforeSave: (values, { editing }) => {
      if (steps.length === 0) {
        Toast.warning('请至少添加一个步骤');
        abortSubmit('missing_steps');
      }
      if (steps.some((s) => !s.tableKey)) {
        Toast.warning('存在未选择决策表的步骤');
        abortSubmit('missing_step_table');
      }
      const payload = { name: values.name, description: values.description ?? null, steps };
      return editing ? { ...payload, expectedUpdatedAt: editing.updatedAt } : { ...payload, key: values.key };
    },
    labelWidth: 80,
  });
  const tableOptionsQuery = useWorkflowDesignerDecisionRefOptions('table', modal.visible);
  const tableOptions = tableOptionsQuery.data ?? [];

  const openCreate = () => {
    setSteps([]);
    modal.openCreate();
  };
  const openEdit = (r: RuleDecisionFlow) => {
    setSteps(r.steps);
    modal.openEdit(r);
  };

  const setStep = (i: number, patch: Partial<RuleFlowStep>) =>
    setSteps((prev) => prev.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  const addStep = () => setSteps((prev) => [...prev, { id: newStepId(), tableKey: '' }]);
  const delStep = (i: number) => setSteps((prev) => prev.filter((_, k) => k !== i));
  const moveStep = (i: number, dir: -1 | 1) =>
    setSteps((prev) => {
      const target = i + dir;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[target]] = [next[target], next[i]];
      return next;
    });

  const handlePublish = (r: RuleDecisionFlow) => {
    Modal.confirm({
      title: `发布「${r.name}」？`,
      content: '将把当前步骤固化为运行时快照；引用的决策表必须均已发布',
      onOk: async () => {
        await publishMutation.mutateAsync({ params: { id: r.id } });
        Toast.success('发布成功');
      },
    });
  };
  const handleToggle = (r: RuleDecisionFlow) => {
    Modal.confirm({
      title: r.status === 'disabled' ? `启用「${r.name}」？` : `停用「${r.name}」？`,
      content: r.status === 'disabled' ? '启用后恢复运行时求值' : '停用后运行时求值返回空结果',
      okButtonProps: r.status === 'disabled' ? undefined : { type: 'danger' },
      onOk: async () => {
        await toggleMutation.mutateAsync({ params: { id: r.id }, body: { enabled: r.status === 'disabled' } });
        Toast.success('操作成功');
      },
    });
  };
  const runTest = async () => {
    if (!testRow) return;
    let input: Record<string, unknown>;
    try {
      input = JSON.parse(testInput || '{}');
    } catch {
      Toast.error('输入不是合法 JSON');
      return;
    }
    const res = await testMutation.mutateAsync({ params: { id: testRow.id }, body: { input } });
    if (res) setTestResult(res);
  };

  const operationColumn = useCrudOperationColumn<RuleDecisionFlow>({
    edit: openEdit,
    remove: (r) => deleteMutation.mutateAsync({ params: { id: r.id } }),
    allow: { edit: canEdit, remove: canDelete },
    title: '确定删除？',
    content: '删除后不可恢复',
    extra: (r) => [
      {
        key: 'test',
        label: '测试',
        onClick: () => {
          setTestRow(r);
          setTestInput(DEFAULT_TEST_INPUT);
          setTestResult(null);
        },
      },
    ],
    extraBetween: (r) => [
      {
        key: 'publish',
        label: '发布',
        hidden: !canPublish || r.status === 'disabled',
        onClick: () => handlePublish(r),
      },
      { key: 'versions', label: '版本', onClick: () => setVersionsRow(r) },
      {
        key: 'toggle',
        label: r.status === 'disabled' ? '启用' : '停用',
        danger: r.status !== 'disabled',
        hidden: !canPublish,
        onClick: () => handleToggle(r),
      },
    ],
    width: 180,
    desktopInlineKeys: ['edit', 'publish'],
  });

  const columns: ColumnProps<RuleDecisionFlow>[] = [
    { title: 'Key', dataIndex: 'key', width: 240, render: (t: string) => <Text code>{t}</Text> },
    { title: '名称', dataIndex: 'name', ...sortColumn('name'), minWidth: 180, render: renderEllipsis },
    {
      title: '步骤',
      width: 220,
      render: (_: unknown, r: RuleDecisionFlow) => (
        <Text type="tertiary" size="small" ellipsis={{ showTooltip: true }} style={{ maxWidth: 200 }}>
          {r.steps.map((s) => s.label || s.tableKey).join(' → ') || EMPTY_PLACEHOLDER}
        </Text>
      ),
    },
    { title: '版本', dataIndex: 'version', width: 70 },
    { ...createdAtColumn, ...sortColumn('createdAt') },
    // 固定列必须连续贴在末尾：createdAtColumn 不带 fixed，夹在状态与操作列之间会撕开右侧固定层
    overflowTagColumn<RuleDecisionFlow>({
      title: '状态',
      dataIndex: 'status',
      width: 132,
      fixed: 'right',
      contentWidth: 100,
      getItems: (s, record) => {
        const status = s as string;
        return [
          { key: 'status', label: STATUS[status]?.text ?? status, color: STATUS[status]?.color },
          ...(record.dirty && status === 'published'
            ? [{ key: 'dirty', label: '改动未发布', color: 'orange' as const }]
            : []),
        ];
      },
      tagSize: 'small',
    }),
    operationColumn,
  ];

  return (
    <div className="page-container">
      <ListSearchToolbar
        page={page}
        filters={['keyword']}
        create={canCreate ? <CreateButton onClick={openCreate} /> : null}
      />
      <ConfigurableTable
        columns={columns}
        empty="暂无数据"
        onChange={(change) => changeSort(change, page.resetPage)}
        {...tableProps}
      />

      <AppModal {...modal.modalProps} width={880} bodyStyle={{ maxHeight: '72vh', overflowY: 'auto' }}>
        {/* oxlint-disable-next-line eslint-js/no-restricted-syntax -- 表单之后是独立维护的步骤编排区，属复合弹窗 */}
        <Form key={modal.formKey} {...modal.formProps}>
          <Form.Input
            field="key"
            label="Key"
            disabled={modal.isEdit}
            rules={[{ required: true, message: 'key 必填' }]}
            placeholder="如 risk_decision_flow"
          />
          <Form.Input field="name" label="名称" rules={[{ required: true, message: '名称必填' }]} />
          <Form.TextArea field="description" label="描述" autosize={{ minRows: 2, maxRows: 3 }} maxCount={500} />
        </Form>
        <div style={{ marginTop: 12 }}>
          <Space spacing={8} align="center">
            <Text strong>步骤编排</Text>
            <Text type="tertiary" size="small">
              按序执行；前序输出并入 scope，后续步骤条件与决策表输入表达式可直接引用其输出键
            </Text>
          </Space>
          <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
            {steps.map((s, i) => (
              <div
                key={s.id}
                style={{
                  display: 'flex',
                  gap: 6,
                  alignItems: 'center',
                  padding: 8,
                  border: '1px solid var(--semi-color-border)',
                  borderRadius: 'var(--semi-border-radius-medium)',
                }}
              >
                <Tag size="small">{i + 1}</Tag>
                <Select
                  size="small"
                  value={s.tableKey || undefined}
                  onChange={(v) => setStep(i, { tableKey: String(v ?? '') })}
                  optionList={tableOptions}
                  filter
                  placeholder="选择已发布决策表"
                  style={{ width: 220 }}
                  emptyContent="暂无已发布决策表"
                />
                <Input
                  size="small"
                  value={s.label ?? ''}
                  onChange={(v) => setStep(i, { label: v || undefined })}
                  placeholder="步骤名(可选)"
                  style={{ width: 130 }}
                />
                <Input
                  size="small"
                  value={s.condition ?? ''}
                  onChange={(v) => setStep(i, { condition: v || undefined })}
                  placeholder="前置条件表达式(可选)，如 level === 'gold'"
                  style={{ flex: 1, minWidth: 180 }}
                />
                <Input
                  size="small"
                  value={s.outputNamespace ?? ''}
                  onChange={(v) => setStep(i, { outputNamespace: v || undefined })}
                  placeholder="命名空间(可选)"
                  style={{ width: 130 }}
                />
                <Button
                  size="small"
                  theme="borderless"
                  icon={<ChevronUp size={14} />}
                  disabled={i === 0}
                  onClick={() => moveStep(i, -1)}
                />
                <Button
                  size="small"
                  theme="borderless"
                  icon={<ChevronDown size={14} />}
                  disabled={i === steps.length - 1}
                  onClick={() => moveStep(i, 1)}
                />
                <Button
                  size="small"
                  theme="borderless"
                  type="danger"
                  icon={<Trash2 size={14} />}
                  onClick={() => delStep(i)}
                />
              </div>
            ))}
          </div>
          <Button size="small" theme="borderless" icon={<Plus size={14} />} onClick={addStep} style={{ marginTop: 8 }}>
            加步骤
          </Button>
        </div>
      </AppModal>

      <SideSheet
        title={`测试求值 · ${testRow?.name ?? ''}`}
        visible={!!testRow}
        onCancel={() => setTestRow(null)}
        width={640}
      >
        <Text type="tertiary" size="small">
          输入 JSON（作为初始 scope，如 {'{ "form": { "amount": 5000 } }'}）
        </Text>
        <JsonEditor
          value={testInput}
          onChange={setTestInput}
          height={180}
          aria-label="测试输入 JSON"
          style={{ marginTop: 8 }}
        />
        <Button type="primary" loading={testMutation.isPending} onClick={runTest} style={{ marginTop: 8 }}>
          运行
        </Button>
        {testResult && (
          <div style={{ marginTop: 16, display: 'grid', gap: 12 }}>
            <div>
              <Text strong>最终输出</Text>
              <JsonBlock value={testResult.outputs} style={{ marginTop: 6 }} />
            </div>
            <Text strong>步骤 Trace</Text>
            <List
              dataSource={testResult.steps}
              renderItem={(s, i) => (
                <List.Item
                  main={
                    <div>
                      <Space spacing={8} wrap>
                        <Tag size="small">{i + 1}</Tag>
                        <Text strong>{s.label || s.tableKey}</Text>
                        {s.skipped ? (
                          <Tag size="small" color="grey">
                            {s.skipReason === 'condition'
                              ? '条件跳过'
                              : s.skipReason === 'unavailable'
                                ? '表不可用'
                                : '异常跳过'}
                          </Tag>
                        ) : (
                          <Tag size="small" color={s.matched ? 'green' : 'red'}>
                            {s.matched
                              ? '命中'
                              : s.reason === 'unique_conflict'
                                ? '唯一冲突'
                                : s.reason === 'any_conflict'
                                  ? '输出不一致'
                                  : '未命中'}
                          </Tag>
                        )}
                        {!s.skipped && s.matchedRowIds.length > 0 && (
                          <Text type="tertiary" size="small">
                            行 {s.matchedRowIds.join(', ')}
                          </Text>
                        )}
                      </Space>
                      {s.error && (
                        <Text type="danger" size="small" style={{ display: 'block', marginTop: 4 }}>
                          {s.error}
                        </Text>
                      )}
                      {!s.skipped && (
                        <Text type="tertiary" size="small" style={{ display: 'block', marginTop: 4 }}>
                          out: {JSON.stringify(s.outputs)}
                        </Text>
                      )}
                    </div>
                  }
                />
              )}
            />
          </div>
        )}
      </SideSheet>

      <RuleVersionHistorySheet
        titleName={versionsRow?.name}
        visible={!!versionsRow}
        versions={versionsQuery.data ?? []}
        loading={rollbackMutation.isPending}
        canRollback={canEdit}
        versionOf={(v) => v.version}
        publishedAtOf={(v) => v.publishedAt}
        onClose={() => setVersionsRow(null)}
        onRollback={(v) =>
          versionsRow
            ? rollbackMutation.mutateAsync({ params: { id: versionsRow.id, version: v.version } })
            : Promise.resolve()
        }
      />
    </div>
  );
}
