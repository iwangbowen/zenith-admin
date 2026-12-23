import { useState } from 'react';
import { ListSearchToolbar, useCrudOperationColumn } from '@/components/list-page';
import { Button, Col, Form, Input, Row, Select, Space, Spin, Tag, Toast, Switch, Typography } from '@douyinfe/semi-ui';
import { Plus, Trash2, Flame } from 'lucide-react';
import {
  MP_AUTO_REPLY_MATCH_OPTIONS,
  MP_AUTO_REPLY_TYPE_LABELS,
  MP_AUTO_REPLY_TYPE_OPTIONS,
  MP_REPLY_CONTENT_TYPE_LABELS,
  MP_REPLY_CONTENT_TYPE_OPTIONS,
  mpAutoReplyContract,
} from '@zenith/shared/mp';
import type {
  CreateMpAutoReplyInput,
  MpAutoReply,
  MpAutoReplyType,
  MpReplyContentType,
  MpReplyArticle,
} from '@zenith/shared/mp';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import { AppModal } from '@/components/AppModal';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createdAtColumn, EMPTY_PLACEHOLDER, renderEllipsis } from '@/utils/table-columns';
import { useDictItems } from '@/hooks/useDictItems';
import { useMpAccounts } from './useMpAccounts';
import { MpAccountRequiredBanner } from './MpAccountRequiredBanner';
import { MpAccountSwitcher } from './MpAccountSwitcher';
import {
  useDeleteMpAutoReplies,
  useDeleteMpUnmatchedKeyword,
  useMpAutoReplyList,
  useMpAutoReplyMaterials,
  useMpUnmatchedKeywords,
  useSaveMpAutoReply,
} from '@/hooks/queries/mp-auto-replies';
import { CreateButton } from '@/components/toolbar-controls';
import { abortSubmit } from '@/lib/abort-submit';
import { useListPage } from '@/hooks/useListPage';
import { EditFormModal } from '@/components/EditFormModal';

const TYPE_TAG_COLOR: Record<MpAutoReplyType, 'green' | 'blue' | 'orange'> = {
  subscribe: 'green',
  keyword: 'blue',
  default: 'orange',
};

function summarizeReply(r: MpAutoReply): string {
  switch (r.contentType) {
    case 'image':
      return `[图片] ${r.mediaId ?? ''}`;
    case 'voice':
      return `[语音] ${r.mediaId ?? ''}`;
    case 'video':
      return `[视频] ${r.content || r.mediaId || ''}`;
    case 'news':
      return `[图文] ${(r.newsArticles ?? []).map((a) => a.title).join('、')}`;
    default:
      return r.content ?? '';
  }
}

const emptyArticle = (): MpReplyArticle => ({ title: '', description: '', picUrl: '', url: '' });

export default function MpAutoRepliesPage() {
  const { hasPermission: can } = usePermission();
  const { options: statusOptions } = useDictItems('common_status');
  const { accounts, currentId, setCurrentId, loading: accountsLoading } = useMpAccounts();
  const page = useListPage({
    urlKey: 'list',
    contract: mpAutoReplyContract,
    resetKey: currentId,
    useList: useMpAutoReplyList,
    params: { accountId: currentId ?? 0 },
    enabled: !!currentId,
  });
  const { tableProps } = page;

  const [modalType, setModalType] = useState<MpAutoReplyType>('keyword');
  const [contentType, setContentType] = useState<MpReplyContentType>('text');
  const [articles, setArticles] = useState<MpReplyArticle[]>([emptyArticle()]);
  const materialsQuery = useMpAutoReplyMaterials(currentId);
  const materials = (materialsQuery.data?.list ?? []).filter((m) => m.wechatMediaId);
  const saveMutation = useSaveMpAutoReply();
  const toggleMutation = useSaveMpAutoReply();
  const deleteMutation = useDeleteMpAutoReplies();
  const togglingId = toggleMutation.isPending ? (toggleMutation.variables?.id ?? null) : null;

  const modal = useEditModal<MpAutoReply, Partial<CreateMpAutoReplyInput>>({
    entityName: '自动回复',
    save: saveMutation,
    defaults: { matchType: 'contain', content: '', mediaId: '', status: 'enabled', sort: 0, transferToKf: false },
    toValues: (record) => ({
      keyword: record.keyword ?? '',
      matchType: record.matchType,
      content: record.content ?? '',
      mediaId: record.mediaId ?? '',
      status: record.status,
      sort: record.sort,
      transferToKf: record.transferToKf,
    }),
    beforeSave: (values, { isEdit }) => {
      if (!currentId) abortSubmit('validation');
      const payload: Partial<CreateMpAutoReplyInput> = {
        contentType,
        matchType: values.matchType,
        keyword: values.keyword,
        sort: values.sort,
        status: values.status,
        transferToKf: values.transferToKf ?? false,
      };
      if (contentType === 'text') {
        payload.content = values.content;
      } else if (contentType === 'news') {
        const valid = articles.filter((a) => a.title.trim() && a.url.trim());
        if (valid.length === 0) {
          Toast.error('图文回复至少需要一篇有标题和链接的文章');
          abortSubmit('validation');
        }
        payload.newsArticles = valid;
      } else {
        payload.mediaId = values.mediaId;
        if (contentType === 'video') payload.content = values.content || undefined;
      }
      return isEdit ? payload : { ...payload, accountId: currentId, replyType: modalType };
    },
  });

  const openCreate = () => {
    setModalType('keyword');
    setContentType('text');
    setArticles([emptyArticle()]);
    modal.openCreate();
  };
  const openEdit = (record: MpAutoReply) => {
    setModalType(record.replyType);
    setContentType(record.contentType);
    setArticles(record.newsArticles?.length ? record.newsArticles.map((a) => ({ ...a })) : [emptyArticle()]);
    modal.openEdit(record);
  };

  const materialOptions = (type: MpReplyContentType) =>
    materials
      .filter((m) => m.type === type)
      .map((m) => ({ label: `${m.name}（${m.wechatMediaId}）`, value: m.wechatMediaId as string }));

  const handleToggle = async (record: MpAutoReply, status: 'enabled' | 'disabled') => {
    await toggleMutation.mutateAsync({ id: record.id, values: { status } });
    Toast.success(status === 'enabled' ? '已启用' : '已禁用');
  };

  const updateArticle = (idx: number, patch: Partial<MpReplyArticle>) => {
    setArticles((prev) => prev.map((a, i) => (i === idx ? { ...a, ...patch } : a)));
  };

  const operationColumn = useCrudOperationColumn<MpAutoReply>({
    permission: 'mp:reply',
    edit: openEdit,
    remove: deleteMutation,
    title: '确定要删除该自动回复吗？',
    width: 150,
    desktopInlineKeys: ['edit', 'delete'],
    menuAriaLabel: '自动回复操作',
  });

  const columns = [
    {
      title: '类型',
      dataIndex: 'replyType',
      width: 110,
      render: (v: MpAutoReplyType) => (
        <Tag color={TYPE_TAG_COLOR[v]} type="light">
          {MP_AUTO_REPLY_TYPE_LABELS[v]}
        </Tag>
      ),
    },
    { title: '关键词', dataIndex: 'keyword', width: 130, render: (v: string | null) => v || EMPTY_PLACEHOLDER },
    {
      title: '匹配',
      dataIndex: 'matchType',
      width: 80,
      render: (v: string, r: MpAutoReply) =>
        r.replyType === 'keyword' ? (v === 'exact' ? '全匹配' : '包含') : EMPTY_PLACEHOLDER,
    },
    {
      title: '内容类型',
      dataIndex: 'contentType',
      width: 90,
      render: (v: MpReplyContentType) => (
        <Tag type="light" color="violet">
          {MP_REPLY_CONTENT_TYPE_LABELS[v]}
        </Tag>
      ),
    },
    {
      title: '回复内容',
      dataIndex: 'content',
      minWidth: 260,
      render: (_: unknown, r: MpAutoReply) => renderEllipsis(summarizeReply(r)),
    },
    createdAtColumn,
    {
      title: '状态',
      dataIndex: 'status',
      width: 80,
      align: 'center' as const,
      fixed: 'right' as const,
      render: (v: string, record: MpAutoReply) => (
        <Switch
          size="small"
          checked={v === 'enabled'}
          loading={togglingId === record.id}
          disabled={!can('mp:reply:update')}
          onChange={(ck: boolean) => void handleToggle(record, ck ? 'enabled' : 'disabled')}
        />
      ),
    },
    operationColumn,
  ];

  const [hotwordsVisible, setHotwordsVisible] = useState(false);
  const hotwordsQuery = useMpUnmatchedKeywords(currentId, hotwordsVisible);
  const hotwords = hotwordsQuery.data?.list ?? [];
  const deleteHotwordMutation = useDeleteMpUnmatchedKeyword();

  const openHotwords = () => {
    if (!currentId) return;
    setHotwordsVisible(true);
  };

  const handleDeleteHotword = async (id: number) => {
    await deleteHotwordMutation.mutateAsync({ params: { id } });
  };

  const hotwordsButton = can('mp:reply:list') ? (
    <Button icon={<Flame size={14} />} disabled={!currentId} onClick={() => void openHotwords()}>
      未命中热词
    </Button>
  ) : null;

  return (
    <div className="page-container">
      <ListSearchToolbar
        page={page}
        filters={['keyword', 'replyType']}
        extraFilters={
          <MpAccountSwitcher accounts={accounts} value={currentId} onChange={setCurrentId} loading={accountsLoading} />
        }
        create={<CreateButton permission="mp:reply:create" onClick={openCreate} disabled={!currentId} />}
        actions={hotwordsButton}
        filterTitle="自动回复筛选"
        actionTitle="自动回复操作"
      />

      <MpAccountRequiredBanner loading={accountsLoading} accountCount={accounts.length} />

      <ConfigurableTable columns={columns} {...tableProps} />

      <EditFormModal modal={modal} width={640}>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Slot label="回复类型">
              <Select
                style={{ width: '100%' }}
                optionList={MP_AUTO_REPLY_TYPE_OPTIONS}
                value={modalType}
                disabled={modal.isEdit}
                onChange={(v) => setModalType(v as MpAutoReplyType)}
              />
            </Form.Slot>
          </Col>
          {modalType === 'keyword' && (
            <Col span={12}>
              <Form.Select
                field="matchType"
                label="匹配方式"
                style={{ width: '100%' }}
                optionList={MP_AUTO_REPLY_MATCH_OPTIONS}
              />
            </Col>
          )}
        </Row>
        {modalType === 'keyword' && (
          <Row gutter={16}>
            <Col span={12}>
              <Form.Input
                field="keyword"
                label="关键词"
                placeholder="请输入关键词"
                rules={[{ required: true, message: '请输入关键词' }]}
              />
            </Col>
            <Col span={12}>
              <Form.InputNumber field="sort" label="优先级" style={{ width: '100%' }} min={0} />
            </Col>
          </Row>
        )}

        <Form.Slot label="内容类型">
          <Select
            style={{ width: '100%' }}
            optionList={MP_REPLY_CONTENT_TYPE_OPTIONS}
            value={contentType}
            onChange={(v) => setContentType(v as MpReplyContentType)}
          />
        </Form.Slot>

        {contentType === 'text' && (
          <Form.TextArea
            field="content"
            label="回复内容"
            rows={4}
            placeholder="请输入回复内容"
            rules={[{ required: true, message: '请输入回复内容' }]}
          />
        )}

        {(contentType === 'image' || contentType === 'voice' || contentType === 'video') && (
          <>
            <Form.Select
              field="mediaId"
              label="素材"
              style={{ width: '100%' }}
              filter
              showClear
              placeholder={`请选择${MP_REPLY_CONTENT_TYPE_LABELS[contentType]}素材（来自素材库的永久素材）`}
              optionList={materialOptions(contentType)}
              rules={[{ required: true, message: '请选择素材' }]}
              emptyContent="暂无对应类型的永久素材，请先在「素材管理」上传"
            />
            {contentType === 'video' && (
              <Form.Input field="content" label="视频标题" placeholder="可选，被动回复时作为视频标题" />
            )}
          </>
        )}

        {contentType === 'news' && (
          <Form.Slot label="图文文章">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {articles.map((a, idx) => (
                <div
                  key={idx}
                  style={{
                    border: '1px solid var(--semi-color-border)',
                    borderRadius: 'var(--semi-border-radius-medium)',
                    padding: 12,
                    position: 'relative',
                  }}
                >
                  <div
                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}
                  >
                    <Typography.Text type="secondary" size="small">
                      文章 {idx + 1}
                    </Typography.Text>
                    {articles.length > 1 && (
                      <Button
                        theme="borderless"
                        type="danger"
                        size="small"
                        icon={<Trash2 size={13} />}
                        onClick={() => setArticles((prev) => prev.filter((_, i) => i !== idx))}
                      />
                    )}
                  </div>
                  <Space vertical style={{ width: '100%' }} spacing={8}>
                    <Input
                      prefix="标题"
                      value={a.title}
                      onChange={(v) => updateArticle(idx, { title: v })}
                      placeholder="必填"
                    />
                    <Input
                      prefix="链接"
                      value={a.url}
                      onChange={(v) => updateArticle(idx, { url: v })}
                      placeholder="必填，https://"
                    />
                    <Input
                      prefix="封面"
                      value={a.picUrl ?? ''}
                      onChange={(v) => updateArticle(idx, { picUrl: v })}
                      placeholder="可选，图片 URL"
                    />
                    <Input
                      prefix="摘要"
                      value={a.description ?? ''}
                      onChange={(v) => updateArticle(idx, { description: v })}
                      placeholder="可选"
                    />
                  </Space>
                </div>
              ))}
              {articles.length < 8 && (
                <Button
                  theme="light"
                  type="primary"
                  icon={<Plus size={13} />}
                  onClick={() => setArticles((prev) => [...prev, emptyArticle()])}
                >
                  添加文章
                </Button>
              )}
            </div>
          </Form.Slot>
        )}

        <Form.Select field="status" label="状态" style={{ width: '100%' }} optionList={statusOptions} />
        <Form.Switch field="transferToKf" label="命中转人工" extraText="命中该关键词后引导粉丝进入多客服会话队列" />
      </EditFormModal>

      <AppModal
        title="未命中热词（优化关键词库参考）"
        visible={hotwordsVisible}
        footer={null}
        onCancel={() => setHotwordsVisible(false)}
        width={520}
      >
        <Spin spinning={hotwordsQuery.isFetching}>
          {hotwords.length === 0 ? (
            <Typography.Text type="tertiary">暂无未命中热词记录</Typography.Text>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 360, overflowY: 'auto' }}>
              {hotwords.map((h) => (
                <div
                  key={h.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '6px 10px',
                    border: '1px solid var(--semi-color-border)',
                    borderRadius: 'var(--semi-border-radius-medium)',
                  }}
                >
                  <Tag color="orange" type="light">
                    {h.count} 次
                  </Tag>
                  <span style={{ flex: 1 }}>{h.keyword}</span>
                  <Typography.Text type="tertiary" size="small">
                    {h.lastAt}
                  </Typography.Text>
                  <Button
                    theme="borderless"
                    size="small"
                    type="danger"
                    icon={<Trash2 size={12} />}
                    onClick={() => void handleDeleteHotword(h.id)}
                  />
                </div>
              ))}
            </div>
          )}
        </Spin>
      </AppModal>
    </div>
  );
}
