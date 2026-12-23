import PageLoading from '@/components/PageLoading';
import { aiPromptTemplateSortFields } from '@zenith/shared/ai';
import { useState } from 'react';
import { ListSearchToolbar, useCrudOperationColumn } from '@/components/list-page';
import { Button, Col, Form, Modal, Row, SideSheet, Space, Spin, Tag, Toast, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { useQueryClient } from '@tanstack/react-query';
import {
  aiPromptTemplateContract,
  type AiPromptTemplate,
  type AiPromptScope,
  type CreateAiPromptTemplateInput,
} from '@zenith/shared/ai';
import { ConfigurableTable } from '@/components/ConfigurableTable';
import { usePermission } from '@/hooks/usePermission';
import { useServerTableSort, createdAtColumn, EMPTY_PLACEHOLDER, renderEllipsis } from '@/utils/table-columns';
import {
  aiPromptKeys,
  useAiPromptDetail,
  useAiPromptList,
  useDeleteAiPrompts,
  useSaveAiPrompt,
} from '@/hooks/queries/ai-prompts';
import { useAiPromptVersions, useRestoreAiPromptVersion } from '@/hooks/queries/ai-extras';
import { CreateButton } from '@/components/toolbar-controls';
import { useEditModal } from '@/hooks/useEditModal';
import { useListPage } from '@/hooks/useListPage';
import { EditFormModal } from '@/components/EditFormModal';

interface PromptTemplateFormValues {
  name: string;
  content: string;
  description?: string | null;
  category?: string | null;
  scope: AiPromptScope;
  sort: number;
  isEnabled: boolean;
}

const scopeFormOptions = [
  { value: 'system', label: '系统级' },
  { value: 'user', label: '用户私有' },
];

function scopeTag(scope: AiPromptScope) {
  return scope === 'system' ? (
    <Tag color="blue" size="small">
      系统级
    </Tag>
  ) : (
    <Tag color="green" size="small">
      用户私有
    </Tag>
  );
}

function statusTag(enabled: boolean) {
  return enabled ? (
    <Tag color="green" size="small">
      启用
    </Tag>
  ) : (
    <Tag color="grey" size="small">
      禁用
    </Tag>
  );
}

function normalizeNullable(value: unknown) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text ? text : null;
}

export default function PromptTemplatesPage() {
  const { hasPermission } = usePermission();
  const queryClient = useQueryClient();
  const { sort, sortColumn, changeSort } = useServerTableSort(aiPromptTemplateSortFields, { urlKey: 'list' });
  const page = useListPage({
    urlKey: 'list',
    extraQuery: sort,
    contract: aiPromptTemplateContract,
    useList: useAiPromptList,
  });
  const { tableProps } = page;
  const [versionTemplate, setVersionTemplate] = useState<AiPromptTemplate | null>(null);
  const versionsQuery = useAiPromptVersions(versionTemplate?.id ?? null);
  const restoreVersionMutation = useRestoreAiPromptVersion();
  const saveMutation = useSaveAiPrompt();
  const deleteMutation = useDeleteAiPrompts();

  const promptModal = useEditModal<AiPromptTemplate, PromptTemplateFormValues, CreateAiPromptTemplateInput>({
    entityName: '提示词模板',
    save: saveMutation,
    useDetail: useAiPromptDetail,
    defaults: { name: '', content: '', description: '', category: '', scope: 'system', sort: 0, isEnabled: true },
    toValues: (record) => ({
      name: record.name,
      content: record.content,
      description: record.description ?? '',
      category: record.category ?? '',
      scope: record.scope,
      sort: record.sort,
      isEnabled: record.isEnabled,
    }),
    beforeSave: (values) => ({
      name: values.name.trim(),
      content: values.content.trim(),
      description: normalizeNullable(values.description),
      category: normalizeNullable(values.category),
      scope: values.scope ?? 'system',
      sort: Number(values.sort ?? 0),
      isEnabled: Boolean(values.isEnabled),
    }),
  });
  const openEdit = promptModal.openEdit;

  const operationColumn = useCrudOperationColumn<AiPromptTemplate>({
    permissions: { edit: 'ai:prompt:edit', remove: 'ai:prompt:delete' },
    edit: openEdit,
    remove: deleteMutation,
    hidden: { remove: (record) => record.isBuiltin },
    title: '确定要删除该提示词模板吗？',
    content: '删除后不可恢复',
    extraBetween: (record) => [
      {
        key: 'versions',
        label: '版本',
        onClick: () => setVersionTemplate(record),
      },
    ],
    width: 210,
    desktopInlineKeys: ['edit', 'versions', 'delete'],
  });

  const columns: ColumnProps<AiPromptTemplate>[] = [
    { title: '名称', dataIndex: 'name', ...sortColumn('name'), width: 180, render: renderEllipsis },
    { title: '分类', dataIndex: 'category', width: 120, render: renderEllipsis },
    { title: '范围', dataIndex: 'scope', width: 100, render: (scope: AiPromptScope) => scopeTag(scope) },
    { title: '内容', dataIndex: 'content', minWidth: 360, render: renderEllipsis },
    { title: '使用次数', dataIndex: 'usageCount', ...sortColumn('usageCount'), width: 116, align: 'right' },
    { title: '排序', dataIndex: 'sort', width: 80 },
    { ...createdAtColumn, ...sortColumn('createdAt') },
    {
      title: '状态',
      dataIndex: 'isEnabled',
      width: 90,
      fixed: 'right',
      render: (enabled: boolean) => statusTag(enabled),
    },
    operationColumn,
  ];

  if (page.listQuery.isLoading) return <PageLoading inline />;

  return (
    <div className="page-container">
      <ListSearchToolbar
        page={page}
        filters={['keyword', 'scope']}
        create={<CreateButton permission="ai:prompt:create" onClick={promptModal.openCreate} />}
        filterTitle="提示词筛选"
      />

      <ConfigurableTable
        columns={columns}

        empty="暂无提示词模板"
        onChange={(change) => changeSort(change, page.resetPage)}
        {...tableProps}
      />

      <EditFormModal modal={promptModal} width={660}>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Input
              field="name"
              label="名称"
              placeholder="请输入名称"
              rules={[{ required: true, message: '请输入名称' }]}
            />
          </Col>
          <Col span={12}>
            <Form.Input field="category" label="分类" placeholder="请输入分类" />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Select
              field="scope"
              label="范围"
              optionList={scopeFormOptions}
              style={{ width: '100%' }}
              rules={[{ required: true, message: '请选择范围' }]}
            />
          </Col>
          <Col span={12}>
            <Form.InputNumber field="sort" label="排序" min={0} style={{ width: '100%' }} />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Switch field="isEnabled" label="启用" />
          </Col>
        </Row>
        <Form.Input field="description" label="描述" placeholder="请输入描述（可选）" maxLength={300} />
        <Form.TextArea
          field="content"
          label="内容"
          rows={6}
          style={{ width: '100%' }}
          placeholder="请输入提示词内容，支持 {{变量}} 占位符（应用时弹出表单填充，如：请把以下内容翻译成{{目标语言}}）"
          rules={[{ required: true, message: '请输入提示词内容' }]}
        />
      </EditFormModal>
      <SideSheet
        title={`版本历史 — ${versionTemplate?.name ?? ''}`}
        visible={versionTemplate !== null}
        onCancel={() => setVersionTemplate(null)}
        width={560}
      >
        {versionsQuery.isLoading ? (
          <Spin style={{ margin: '48px auto', display: 'block' }} />
        ) : (versionsQuery.data ?? []).length === 0 ? (
          <Typography.Text type="tertiary">暂无历史版本（编辑内容保存后自动留档）</Typography.Text>
        ) : (
          <Space vertical align="start" style={{ width: '100%' }} spacing={12}>
            {(versionsQuery.data ?? []).map((v) => (
              <div
                key={v.id}
                style={{
                  width: '100%',
                  padding: 12,
                  borderRadius: 'var(--semi-border-radius-medium)',
                  border: '1px solid var(--semi-color-border)',
                }}
              >
                <div
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}
                >
                  <Space>
                    <Tag color="blue" size="small">
                      v{v.version}
                    </Tag>
                    <Typography.Text type="tertiary" size="small">
                      {v.creatorName ?? EMPTY_PLACEHOLDER} · {v.createdAt}
                    </Typography.Text>
                  </Space>
                  {hasPermission('ai:prompt:edit') && (
                    <Button
                      theme="borderless"
                      size="small"
                      loading={restoreVersionMutation.isPending}
                      onClick={() => {
                        Modal.confirm({
                          title: `恢复到 v${v.version}？`,
                          content: '当前内容会自动留档为新版本',
                          onOk: async () => {
                            await restoreVersionMutation.mutateAsync({
                              params: { id: versionTemplate!.id, versionId: v.id },
                            });
                            Toast.success('已恢复');
                            void queryClient.invalidateQueries({ queryKey: aiPromptKeys.all });
                          },
                        });
                      }}
                    >
                      恢复此版本
                    </Button>
                  )}
                </div>
                <Typography.Paragraph
                  style={{ fontSize: 13, whiteSpace: 'pre-wrap', margin: 0 }}
                  ellipsis={{ rows: 6, expandable: true, collapsible: true, collapseText: '收起', expandText: '展开' }}
                >
                  {v.content}
                </Typography.Paragraph>
              </div>
            ))}
          </Space>
        )}
      </SideSheet>
    </div>
  );
}
