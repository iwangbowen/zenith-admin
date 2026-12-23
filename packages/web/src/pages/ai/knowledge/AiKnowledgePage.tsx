import { useRef, useState, useEffect } from 'react';
import { optionalNumberField, useListKeyword, usePageSearch } from '@/lib/page-search';
import { deleteAction, useCrudOperationColumn } from '@/components/list-page';
import { Button, Form, SideSheet, Space, Tag, Toast, Typography, Upload } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form/interface';
import { Plus, FileUp, Globe } from 'lucide-react';
import type { AiKnowledgeBase, AiKbDocument, AddAiKbDocumentInput } from '@zenith/shared/ai';
import { AppModal } from '@/components/AppModal';
import { ConfigurableTable } from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { SearchToolbar } from '@/components/SearchToolbar';
import { usePermission } from '@/hooks/usePermission';
import { dateTimeColumn, renderEllipsis } from '@/utils/table-columns';
import {
  useAiKnowledgeBases,
  useSaveAiKnowledgeBase,
  useDeleteAiKnowledgeBase,
  useAiKbDocuments,
  useAiKbChunks,
  useAddAiKbDocument,
  useDeleteAiKbDocument,
  useImportAiKbUrl,
} from '@/hooks/queries/ai-extras';
import { CreateButton, ResetButton } from '@/components/toolbar-controls';
import { KeywordInput } from '@/components/search-filters';
import { usePinyinReady } from '@/hooks/usePinyinReady';
import { textMatches } from '@/utils/pinyin';
import { useEditModal } from '@/hooks/useEditModal';
import { abortSubmit } from '@/lib/abort-submit';
import { EditFormModal } from '@/components/EditFormModal';
import './AiKnowledgePage.css';

const { Text } = Typography;
const documentLabelWidth = 96;

const DOC_STATUS_TAGS = {
  ready: { label: '已就绪', color: 'green' },
  processing: { label: '处理中', color: 'orange' },
  failed: { label: '失败', color: 'red' },
} as const;

/** 知识库管理：个人知识库 CRUD + 文档管理（纯文本 / txt / md） */
const aiKnowledgeSearch = {
  kbId: optionalNumberField({ integer: true, positive: true }),
};

export default function AiKnowledgePage() {
  const { hasPermission } = usePermission();
  const [search, setSearch] = useListKeyword('list');
  const [docsKb, setDocsKb] = useState<AiKnowledgeBase | null>(null);
  const pageSearch = usePageSearch(aiKnowledgeSearch);
  const [viewingDoc, setViewingDoc] = useState<AiKbDocument | null>(null);
  const [urlModalVisible, setUrlModalVisible] = useState(false);
  // useEditModal 例外：网页导入对话框（抓取入库，非实体新增 / 编辑表单）
  const urlFormApi = useRef<FormApi | null>(null);

  const listQuery = useAiKnowledgeBases();
  const kbIdParam = pageSearch.values.kbId;
  const setPageSearch = pageSearch.set;
  useEffect(() => {
    if (!kbIdParam || !listQuery.data) return;
    const target = listQuery.data.find((kb) => kb.id === kbIdParam);
    if (!target) return;
    setDocsKb(target);
    setPageSearch({ kbId: undefined }, { replace: true });
  }, [kbIdParam, listQuery.data, setPageSearch]);
  // 拼音词典就绪后重渲染，补上已输入关键字的拼音命中
  usePinyinReady();
  const list = (listQuery.data ?? []).filter((kb) => textMatches(kb.name, search));
  const saveMutation = useSaveAiKnowledgeBase();
  const deleteMutation = useDeleteAiKnowledgeBase();
  const docsQuery = useAiKbDocuments(docsKb?.id ?? null);
  const chunksQuery = useAiKbChunks(docsKb?.id ?? null, viewingDoc?.id ?? null);
  const addDocMutation = useAddAiKbDocument();
  const importUrlMutation = useImportAiKbUrl();
  const deleteDocMutation = useDeleteAiKbDocument();

  const kbModal = useEditModal<
    AiKnowledgeBase,
    { name: string; description?: string },
    { name: string; description: string | null }
  >({
    entityName: '知识库',
    save: saveMutation,
    defaults: { name: '', description: '' },
    toValues: (record) => ({ name: record.name, description: record.description ?? '' }),
    beforeSave: (values) => ({ name: values.name.trim(), description: values.description?.trim() || null }),
    labelWidth: 70,
  });

  // 文档是知识库的子资源（仅新增）：添加契约绑定知识库 id，由 save 适配层注入
  const docModal = useEditModal<AiKbDocument, Partial<AddAiKbDocumentInput>, AddAiKbDocumentInput>({
    entityName: '文档',
    save: {
      mutateAsync: ({ values }) => {
        if (!docsKb) abortSubmit('validation');
        return addDocMutation.mutateAsync({ params: { id: docsKb.id }, body: values });
      },
      isPending: addDocMutation.isPending,
    },
    beforeSave: (values) => ({ name: (values.name ?? '').trim(), content: values.content ?? '' }),
    successMessage: () => '文档已入库',
    labelWidth: documentLabelWidth,
  });

  async function handleImportUrl() {
    if (!docsKb) return;
    let values: { url: string; name?: string };
    try {
      values = (await urlFormApi.current?.validate()) as { url: string; name?: string };
    } catch {
      abortSubmit('validation');
    }
    await importUrlMutation.mutateAsync({
      params: { id: docsKb.id },
      body: { url: values.url.trim(), name: values.name?.trim() || undefined },
    });
    Toast.success('网页已入库');
    setUrlModalVisible(false);
  }

  /** 读取上传的 txt/md 文件填充表单 */
  function handleFileRead(file: File) {
    if (file.size > 2 * 1024 * 1024) {
      Toast.warning('文件超过 2MB');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const api = docModal.formApi.current;
      api?.setValue('content', String(reader.result ?? ''));
      if (!api?.getValue('name')) {
        api?.setValue('name', file.name.replace(/\.(txt|md|markdown)$/i, ''));
      }
      Toast.success('文件内容已读取');
    };
    reader.readAsText(file);
  }

  const operationColumn = useCrudOperationColumn<AiKnowledgeBase>({
    permissions: { edit: 'ai:kb:edit', remove: 'ai:kb:delete' },
    edit: (record) => {
      kbModal.openEdit(record);
    },
    remove: (record) => deleteMutation.mutateAsync({ params: { id: record.id } }),
    title: '确定要删除该知识库吗？',
    content: '将级联删除全部文档与分块，且解除已挂载对话',
    extra: (record) => [
      {
        key: 'docs',
        label: '文档',
        onClick: () => setDocsKb(record),
      },
    ],
    width: 210,
    desktopInlineKeys: ['docs', 'edit', 'delete'],
  });

  const columns: ColumnProps<AiKnowledgeBase>[] = [
    { title: '名称', dataIndex: 'name', width: 200, render: renderEllipsis },
    { title: '描述', dataIndex: 'description', render: renderEllipsis },
    { title: '文档数', dataIndex: 'documentCount', width: 90, align: 'right' },
    { title: '分块数', dataIndex: 'chunkCount', width: 90, align: 'right' },
    {
      title: '检索方式',
      dataIndex: 'embeddingModel',
      width: 160,
      render: (v: string | null) =>
        v ? (
          <Tag color="green" size="small">
            向量（{v}）
          </Tag>
        ) : (
          <Tag color="grey" size="small">
            关键词
          </Tag>
        ),
    },
    dateTimeColumn('更新时间', 'updatedAt'),
    operationColumn,
  ];

  const docColumns: ColumnProps<AiKbDocument>[] = [
    { title: '文档名称', dataIndex: 'name', render: renderEllipsis },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (v: AiKbDocument['status']) => {
        const cfg = DOC_STATUS_TAGS[v];
        return (
          <Tag color={cfg.color} size="small">
            {cfg.label}
          </Tag>
        );
      },
    },
    { title: '分块', dataIndex: 'chunkCount', width: 70, align: 'right' },
    { title: '字符数', dataIndex: 'charCount', width: 90, align: 'right' },
    dateTimeColumn('时间', 'createdAt'),
    createOperationColumn<AiKbDocument>({
      width: 150,
      desktopInlineKeys: ['view', 'delete'],
      actions: (record) => [
        {
          key: 'view',
          label: '查看',
          onClick: () => setViewingDoc(record),
        },
        deleteAction({
          hidden: !hasPermission('ai:kb:edit'),
          title: '确定要删除该文档吗？',
          run: async () => {
            if (!docsKb) return;
            await deleteDocMutation.mutateAsync({ params: { id: docsKb.id, docId: record.id } });
          },
        }),
      ],
    }),
  ];

  return (
    <div className="page-container">
      <SearchToolbar
        primary={
          <>
            <KeywordInput placeholder="搜索知识库名称" value={search} onChange={(v) => setSearch(String(v ?? ''))} />
            <ResetButton onClick={() => setSearch('')} />
          </>
        }
        actions={<CreateButton permission="ai:kb:create" onClick={kbModal.openCreate} />}
      />
      <ConfigurableTable
        bordered
        columns={columns}
        dataSource={list}
        loading={listQuery.isFetching}
        rowKey="id"
        empty="暂无知识库，点击「新增」创建后即可在智能对话中挂载"
        onRefresh={() => void listQuery.refetch()}
        refreshLoading={listQuery.isFetching}
        pagination={false}
      />

      <EditFormModal modal={kbModal} width={480}>
        <Form.Input
          field="name"
          label="名称"
          placeholder="请输入名称"
          rules={[{ required: true, message: '请输入名称' }]}
        />
        <Form.Input field="description" label="描述" placeholder="可选" maxLength={300} />
      </EditFormModal>

      <SideSheet
        title={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingRight: 8 }}>
            <span>文档管理 — {docsKb?.name}</span>
            {hasPermission('ai:kb:edit') && (
              <Space spacing={8}>
                <Button size="small" icon={<Globe size={13} />} onClick={() => setUrlModalVisible(true)}>
                  导入网页
                </Button>
                <Button type="primary" size="small" icon={<Plus size={13} />} onClick={docModal.openCreate}>
                  添加文档
                </Button>
              </Space>
            )}
          </div>
        }
        visible={docsKb !== null}
        onCancel={() => setDocsKb(null)}
        width={800}
        footer={null}
      >
        <Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 12 }}>
          支持粘贴纯文本或上传 txt / md 文件；配置系统参数「ai_embedding_model」后自动向量化，否则走关键词检索
        </Text>
        <ConfigurableTable
          bordered
          columns={docColumns}
          dataSource={docsQuery.data ?? []}
          loading={docsQuery.isFetching}
          rowKey="id"
          size="small"
          empty="暂无文档"
          pagination={false}
        />
      </SideSheet>

      <AppModal
        title={viewingDoc ? `文档内容 — ${viewingDoc.name}` : '文档内容'}
        visible={viewingDoc !== null}
        onCancel={() => setViewingDoc(null)}
        footer={null}
        width={640}
        closeOnEsc
      >
        {chunksQuery.isLoading ? (
          <div style={{ textAlign: 'center', padding: '32px 0' }}>
            <Text type="tertiary">加载中…</Text>
          </div>
        ) : (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              maxHeight: 480,
              overflowY: 'auto',
              paddingRight: 4,
            }}
          >
            {(chunksQuery.data ?? []).map((chunk, i) => (
              <div
                key={chunk.id}
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--semi-border-radius-medium)',
                  background: 'var(--semi-color-fill-0)',
                  fontSize: 13,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
              >
                <Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 4 }}>
                  分块 {i + 1} / {chunksQuery.data?.length ?? 0} · {chunk.tokenCount} tokens
                </Text>
                {chunk.content}
              </div>
            ))}
            {(chunksQuery.data ?? []).length === 0 && (
              <Text type="tertiary" style={{ textAlign: 'center', padding: '24px 0' }}>
                无分块内容
              </Text>
            )}
          </div>
        )}
      </AppModal>

      <EditFormModal
        modal={docModal}
        title="添加文档"
        width={640}
        formProps={{ className: 'ai-knowledge-document-form' }}
      >
        <div style={{ marginBottom: 8 }}>
          <Upload
            action=""
            accept=".txt,.md,.markdown,text/plain,text/markdown"
            showUploadList={false}
            beforeUpload={({ file }) => {
              const fi = (file as { fileInstance?: File }).fileInstance;
              if (fi) handleFileRead(fi);
              return false;
            }}
          >
            <Button icon={<FileUp size={14} />}>读取 txt / md 文件</Button>
          </Upload>
        </div>
        <Form.Input
          field="name"
          label="文档名称"
          placeholder="请输入名称"
          rules={[{ required: true, message: '请输入名称' }]}
        />
        <Form.TextArea
          field="content"
          label="文档内容"
          rows={10}
          placeholder="粘贴文档纯文本内容（最长 50 万字符），入库时自动按段落分块"
          rules={[{ required: true, message: '请输入内容' }]}
        />
      </EditFormModal>

      <AppModal
        title="从 URL 导入网页"
        visible={urlModalVisible}
        onOk={handleImportUrl}
        onCancel={() => setUrlModalVisible(false)}
        okButtonProps={{ loading: importUrlMutation.isPending }}
        width={520}
        closeOnEsc
      >
        <Form
          key={`url-${docsKb?.id ?? 0}`}
          getFormApi={(api) => {
            urlFormApi.current = api;
          }}
          labelPosition="left"
          labelWidth={documentLabelWidth}
          className="ai-knowledge-document-form"
        >
          <Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 8 }}>
            抓取网页正文（自动去除脚本/导航等噪音）入库分块；仅支持公网可访问的网页/文本链接
          </Text>
          <Form.Input
            field="url"
            label="网页 URL"
            placeholder="https://example.com/docs/guide"
            rules={[
              { required: true, message: '请输入 URL' },
              { pattern: /^https?:\/\/.+/i, message: '请输入合法的 http(s) 链接' },
            ]}
          />
          <Form.Input field="name" label="文档名称" placeholder="留空取网页标题" maxLength={200} />
        </Form>
      </AppModal>
    </div>
  );
}
