import { textSorter } from '@/utils/table-sorters';
import { lazy, Suspense, useMemo, useState } from 'react';
import { Space, Tag, Toast } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { LayoutTemplate } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import type { WorkflowTemplate } from '@zenith/shared/workflow';
import ConfigurableTable from '@/components/ConfigurableTable';
import AppModal from '@/components/AppModal';
import ModalFooter from '@/components/ModalFooter';
import PageLoading from '@/components/PageLoading';
import { usePermission } from '@/hooks/usePermission';
import { useListSearch } from '@/hooks/useListSearch';
import { usePinyinReady } from '@/hooks/usePinyinReady';
import { textMatches } from '@/utils/pinyin';
import { dateTimeColumn, renderEllipsis } from '@/utils/table-columns';
import { ListSearchToolbar, listTableProps, useCrudOperationColumn } from '@/components/list-page';
import { KeywordInput } from '@/components/search-filters';
import WorkflowTemplateFormModal, { type WorkflowTemplateFormValues } from '../components/WorkflowTemplateFormModal';
import {
  useCloneWorkflowTemplate,
  useDeleteWorkflowTemplate,
  useUpdateWorkflowTemplate,
  useWorkflowTemplates,
  workflowTemplateKeys,
} from '@/hooks/queries/workflow-templates';

const WorkflowTemplatePreview = lazy(() => import('../components/WorkflowTemplatePreview'));

export default function WorkflowTemplatesPage() {
  const { hasPermission } = usePermission();
  const navigate = useNavigate();
  const canEdit = hasPermission('workflow:definition:edit');
  const canCreate = hasPermission('workflow:definition:create');

  // 全量模板在客户端过滤：只取草稿 / 已提交双状态与「查询 / 重置必回源」
  const { bindKeyword, submittedParams, handleSearch, handleReset } = useListSearch<{ keyword: string }>({
    urlKey: 'list',
    defaults: { keyword: '' },
    listKey: workflowTemplateKeys.lists,
  });

  const [modalVisible, setModalVisible] = useState(false);
  const [editing, setEditing] = useState<WorkflowTemplate | null>(null);
  const [previewing, setPreviewing] = useState<WorkflowTemplate | null>(null);
  const templatesQuery = useWorkflowTemplates();
  const updateMutation = useUpdateWorkflowTemplate();
  const deleteMutation = useDeleteWorkflowTemplate();
  const cloneMutation = useCloneWorkflowTemplate();
  const templates = useMemo(() => templatesQuery.data ?? [], [templatesQuery.data]);
  const saving = updateMutation.isPending;
  const cloningId = cloneMutation.isPending ? (cloneMutation.variables?.params.id ?? null) : null;

  // 拼音词典就绪后重算过滤，补上已提交关键字的拼音命中；pinyinReady 仅作为重算信号
  const pinyinReady = usePinyinReady();
  const filtered = useMemo(() => {
    const kw = submittedParams.keyword.trim();
    if (!kw) return templates;
    return templates.filter((t) =>
      [t.name, t.code, t.description, t.categoryName].some((v) => textMatches(v ?? '', kw)),
    );
    // oxlint-disable-next-line react/exhaustive-deps
  }, [templates, submittedParams.keyword, pinyinReady]);

  const openEdit = (record: WorkflowTemplate) => {
    setEditing(record);
    setModalVisible(true);
  };

  const closeModal = () => {
    setModalVisible(false);
    setEditing(null);
  };

  const handleSubmit = async (values: WorkflowTemplateFormValues) => {
    if (!editing) return;
    await updateMutation.mutateAsync({
      params: { id: editing.id },
      body: {
        name: values.name,
        code: values.code?.trim() ? values.code.trim() : null,
        description: values.description?.trim() ? values.description.trim() : null,
        categoryName: values.categoryName?.trim() ? values.categoryName.trim() : null,
        icon: values.icon?.trim() ? values.icon.trim() : null,
        color: values.color?.trim() ? values.color.trim() : null,
        sort: values.sort ?? 0,
      },
    });
    Toast.success('已更新');
    closeModal();
  };

  const handleCloneToDefinition = async (record: WorkflowTemplate) => {
    const res = await cloneMutation.mutateAsync({ params: { id: record.id }, body: {} });
    Toast.success('已从模板创建流程');
    setPreviewing(null);
    void navigate({ href: `/workflow/designer/${res.id}` });
  };

  const operationColumn = useCrudOperationColumn<WorkflowTemplate>({
    edit: openEdit,
    remove: (record) => deleteMutation.mutateAsync({ params: { id: record.id } }),
    allow: { edit: canEdit, remove: canEdit },
    title: '确定要删除该模板吗？',
    successMessage: '已删除',
    disabled: { remove: (record) => record.builtin, reason: '系统内置模板不可删除' },
    extra: (record) => [
      {
        key: 'preview',
        label: '预览',
        onClick: () => setPreviewing(record),
      },
      {
        key: 'clone',
        label: '从模板新建',
        hidden: !canCreate,
        loading: cloningId === record.id,
        disabled: cloningId !== null,
        onClick: () => setPreviewing(record),
      },
    ],
    width: 200,
    desktopInlineKeys: ['preview', 'clone'],
  });

  const columns: ColumnProps<WorkflowTemplate>[] = [
    {
      title: '模板名称',
      dataIndex: 'name',
      sorter: textSorter((row: WorkflowTemplate) => row.name),
      width: 220,
      render: (name: string, record: WorkflowTemplate) => (
        <Space spacing={8} align="center">
          {record.color ? (
            <span style={{ width: 10, height: 10, borderRadius: '50%', background: record.color, flexShrink: 0 }} />
          ) : (
            <LayoutTemplate size={14} style={{ color: 'var(--semi-color-primary)', flexShrink: 0 }} />
          )}
          <span>{name}</span>
        </Space>
      ),
    },
    {
      title: '编码',
      dataIndex: 'code',
      width: 200,
      render: renderEllipsis,
    },
    {
      title: '分类',
      dataIndex: 'categoryName',
      width: 120,
      render: (v: string | null) => v || <span style={{ color: 'var(--semi-color-text-2)' }}>—</span>,
    },
    {
      title: '描述',
      dataIndex: 'description',
      minWidth: 240,
      render: renderEllipsis,
    },
    {
      title: '排序',
      dataIndex: 'sort',
      width: 70,
    },
    {
      title: '来源',
      dataIndex: 'builtin',
      width: 100,
      render: (builtin: boolean) => <Tag color={builtin ? 'blue' : 'grey'}>{builtin ? '系统内置' : '自定义'}</Tag>,
    },
    dateTimeColumn('更新时间', 'updatedAt'),
    operationColumn,
  ];

  return (
    <div className="page-container">
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="搜索名称 / 编码 / 描述" {...bindKeyword('keyword')} width={240} />}
        onSearch={handleSearch}
        onReset={handleReset}
      />

      <ConfigurableTable<WorkflowTemplate>
        clientSortKey="list"
        columns={columns}
        {...listTableProps({ ...templatesQuery, data: filtered })}
        pagination={{ pageSize: 10 }}
      />

      <WorkflowTemplateFormModal
        title="编辑模板"
        visible={modalVisible}
        formKey={editing?.id ?? 'edit'}
        showCategorySort
        confirmLoading={saving}
        onCancel={closeModal}
        onSubmit={handleSubmit}
        initValues={{
          name: editing?.name ?? '',
          code: editing?.code ?? '',
          description: editing?.description ?? '',
          categoryName: editing?.categoryName ?? '',
          icon: editing?.icon ?? '',
          color: editing?.color ?? '',
          sort: editing?.sort ?? 0,
        }}
      />

      <AppModal
        title={`模板预览：${previewing?.name ?? ''}`}
        visible={previewing !== null}
        onCancel={() => {
          if (!cloneMutation.isPending) setPreviewing(null);
        }}
        width={880}
        bodyStyle={{ maxHeight: '70vh', overflowY: 'auto' }}
        footer={
          canCreate ? (
            <ModalFooter
              onCancel={() => {
                if (!cloneMutation.isPending) setPreviewing(null);
              }}
              onOk={() => previewing && handleCloneToDefinition(previewing)}
              okText="从模板新建"
              loading={cloneMutation.isPending}
            />
          ) : null
        }
      >
        {previewing && (
          <Suspense fallback={<PageLoading inline />}>
            <WorkflowTemplatePreview key={previewing.id} template={previewing} />
          </Suspense>
        )}
      </AppModal>
    </div>
  );
}
