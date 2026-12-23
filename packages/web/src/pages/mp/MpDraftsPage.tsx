import { useEffect, useState } from 'react';
import { ListSearchToolbar, useCrudOperationColumn } from '@/components/list-page';
import { Button, Input, Space, Spin, Tag, Toast, Typography, TextArea } from '@douyinfe/semi-ui';
import { Plus, Trash2 } from 'lucide-react';
import { mpDraftContract, type MpDraft, type MpArticle } from '@zenith/shared/mp';
import { usePermission } from '@/hooks/usePermission';
import { AppModal } from '@/components/AppModal';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createdAtColumn, EMPTY_PLACEHOLDER, renderEllipsis } from '../../utils/table-columns';
import { useMpAccounts } from './useMpAccounts';
import { MpAccountRequiredBanner } from './MpAccountRequiredBanner';
import { MpAccountSwitcher } from './MpAccountSwitcher';
import {
  useDeleteMpDrafts,
  useMpDraftDetail,
  useMpDraftList,
  usePushMpDraft,
  useSaveMpDraft,
} from '@/hooks/queries/mp-drafts';
import { CreateButton } from '@/components/toolbar-controls';
import { abortSubmit } from '@/lib/abort-submit';
import { useListPage } from '@/hooks/useListPage';

const blankArticle = (): MpArticle => ({
  title: '',
  author: '',
  digest: '',
  content: '',
  thumbUrl: '',
  showCoverPic: true,
});

export default function MpDraftsPage() {
  const { hasPermission: can } = usePermission();
  const { accounts, currentId, setCurrentId, loading: accountsLoading } = useMpAccounts();
  const page = useListPage({
    urlKey: 'list',
    contract: mpDraftContract,
    resetKey: currentId,
    useList: useMpDraftList,
    params: { accountId: currentId ?? 0 },
    enabled: !!currentId,
  });
  const { tableProps } = page;

  const [modalVisible, setModalVisible] = useState(false);
  const [editingRecord, setEditingRecord] = useState<MpDraft | null>(null);
  const [articles, setArticles] = useState<MpArticle[]>([blankArticle()]);
  const detailQuery = useMpDraftDetail(editingRecord?.id, modalVisible);

  const saveMutation = useSaveMpDraft();
  const pushMutation = usePushMpDraft();
  const deleteMutation = useDeleteMpDrafts();
  const pushingId = pushMutation.isPending ? (pushMutation.variables?.params.id ?? null) : null;

  useEffect(() => {
    if (modalVisible && editingRecord)
      setArticles(detailQuery.data?.articles.length ? detailQuery.data.articles : [blankArticle()]);
  }, [modalVisible, editingRecord, detailQuery.data]);

  const openCreate = () => {
    setEditingRecord(null);
    setArticles([blankArticle()]);
    setModalVisible(true);
  };
  const openEdit = (record: MpDraft) => {
    setEditingRecord(record);
    setArticles([blankArticle()]);
    setModalVisible(true);
  };

  const updateArticle = (i: number, patch: Partial<MpArticle>) =>
    setArticles((prev) => prev.map((a, idx) => (idx === i ? { ...a, ...patch } : a)));
  const addArticle = () => setArticles((prev) => [...prev, blankArticle()]);
  const removeArticle = (i: number) => setArticles((prev) => prev.filter((_, idx) => idx !== i));

  const handleSubmit = async () => {
    if (!currentId) return;
    for (const a of articles) {
      if (!a.title.trim()) {
        Toast.error('每篇图文都需要标题');
        abortSubmit('validation');
      }
      if (!a.content.trim()) {
        Toast.error('每篇图文都需要正文');
        abortSubmit('validation');
      }
    }
    await saveMutation.mutateAsync({ id: editingRecord?.id, values: { accountId: currentId, articles } });
    Toast.success(editingRecord ? '更新成功' : '创建成功');
    setModalVisible(false);
  };

  const handlePush = async (record: MpDraft) => {
    await pushMutation.mutateAsync({ params: { id: record.id } });
    Toast.success('已推送到微信草稿箱');
  };

  const operationColumn = useCrudOperationColumn<MpDraft>({
    permission: 'mp:draft',
    edit: openEdit,
    remove: deleteMutation,
    title: (record) => `确定删除图文「${record.title}」吗？`,
    extraBetween: (record) => [
      {
        key: 'push',
        label: '推送',
        loading: pushingId === record.id,
        hidden: !can('mp:draft:push'),
        onClick: () => void handlePush(record),
      },
    ],
    width: 210,
    desktopInlineKeys: ['edit', 'push', 'delete'],
    menuAriaLabel: '图文草稿操作',
  });

  const columns = [
    { title: '标题', dataIndex: 'title', minWidth: 220, render: renderEllipsis },
    { title: '文章数', dataIndex: 'articles', width: 90, render: (v: MpArticle[]) => `${v?.length ?? 0} 篇` },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (v: string) =>
        v === 'published' ? (
          <Tag color="green" type="light">
            已推送
          </Tag>
        ) : (
          <Tag color="grey" type="light">
            草稿
          </Tag>
        ),
    },
    {
      title: '微信 MediaID',
      dataIndex: 'wechatMediaId',
      width: 200,
      render: (v: string | null) => v || EMPTY_PLACEHOLDER,
    },
    createdAtColumn,
    operationColumn,
  ];

  return (
    <div className="page-container">
      <ListSearchToolbar
        page={page}
        filters={['keyword']}
        extraFilters={
          <MpAccountSwitcher accounts={accounts} value={currentId} onChange={setCurrentId} loading={accountsLoading} />
        }
        create={
          <CreateButton permission="mp:draft:create" onClick={openCreate} disabled={!currentId}>
            新增图文
          </CreateButton>
        }
        filterTitle="图文草稿筛选"
      />

      <MpAccountRequiredBanner loading={accountsLoading} accountCount={accounts.length} />

      <ConfigurableTable columns={columns} {...tableProps} />

      <AppModal
        title={editingRecord ? '编辑图文' : '新增图文'}
        visible={modalVisible}
        onOk={handleSubmit}
        onCancel={() => setModalVisible(false)}
        confirmLoading={saveMutation.isPending}
        okButtonProps={{ disabled: !!editingRecord && detailQuery.isFetching }}
        width={760}
      >
        <Spin spinning={!!editingRecord && detailQuery.isFetching}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxHeight: '60vh', overflow: 'auto' }}>
            {articles.map((a, i) => (
              <div
                key={i}
                style={{
                  border: '1px solid var(--semi-color-border)',
                  borderRadius: 'var(--semi-border-radius-medium)',
                  padding: 12,
                }}
              >
                <div
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}
                >
                  <Typography.Text strong>第 {i + 1} 篇</Typography.Text>
                  {articles.length > 1 && (
                    <Button
                      theme="borderless"
                      type="danger"
                      size="small"
                      icon={<Trash2 size={13} />}
                      onClick={() => removeArticle(i)}
                    >
                      移除
                    </Button>
                  )}
                </div>
                <Space vertical align="start" style={{ width: '100%' }}>
                  <Input
                    prefix="标题"
                    value={a.title}
                    onChange={(v) => updateArticle(i, { title: v })}
                    placeholder="文章标题"
                  />
                  <div style={{ display: 'flex', gap: 8, width: '100%' }}>
                    <Input
                      prefix="作者"
                      value={a.author ?? ''}
                      onChange={(v) => updateArticle(i, { author: v })}
                      placeholder="作者"
                      style={{ flex: 1 }}
                    />
                    <Input
                      prefix="封面"
                      value={a.thumbUrl ?? ''}
                      onChange={(v) => updateArticle(i, { thumbUrl: v })}
                      placeholder="封面图 URL"
                      style={{ flex: 2 }}
                    />
                  </div>
                  <Input
                    prefix="摘要"
                    value={a.digest ?? ''}
                    onChange={(v) => updateArticle(i, { digest: v })}
                    placeholder="摘要（选填）"
                  />
                  <TextArea
                    value={a.content}
                    onChange={(v) => updateArticle(i, { content: v })}
                    rows={4}
                    placeholder="正文内容（支持 HTML）"
                  />
                </Space>
              </div>
            ))}
            <Button theme="light" icon={<Plus size={14} />} onClick={addArticle} style={{ alignSelf: 'flex-start' }}>
              添加一篇
            </Button>
          </div>
        </Spin>
      </AppModal>
    </div>
  );
}
