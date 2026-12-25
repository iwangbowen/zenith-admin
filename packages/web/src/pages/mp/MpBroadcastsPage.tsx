import { useState } from 'react';
import { listTableProps, ListSearchToolbar, useCrudOperationColumn } from '@/components/list-page';
import { Form, Modal, Select, Tag, Toast, Banner, Tooltip, Input, Descriptions } from '@douyinfe/semi-ui';
import PageLoading from '@/components/PageLoading';
import {
  MP_BROADCAST_STATUS_OPTIONS,
  MP_BROADCAST_TYPE_LABELS,
  MP_BROADCAST_TYPE_OPTIONS,
  mpBroadcastContract,
} from '@zenith/shared/mp';
import { useRecoverableCommand } from '@/hooks/queries/commands';
import type {
  CreateMpBroadcastInput,
  MpBroadcast,
  MpBroadcastType,
  MpBroadcastTarget,
  MpBroadcastStatus,
} from '@zenith/shared/mp';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import { formatDateTimeForApi } from '@/utils/date';
import { AppModal } from '@/components/AppModal';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createdAtColumn, dateTimeColumn, EMPTY_PLACEHOLDER, renderEllipsis } from '@/utils/table-columns';
import { useListSearch } from '@/hooks/useListSearch';
import { useMpAccounts } from './useMpAccounts';
import { MpAccountRequiredBanner } from './MpAccountRequiredBanner';
import { MpAccountSwitcher } from './MpAccountSwitcher';
import {
  mpBroadcastKeys,
  useDeleteMpBroadcasts,
  useMpBroadcastAux,
  useMpBroadcastList,
  useMpBroadcastResult,
  usePreviewMpBroadcast,
  useSaveMpBroadcast,
  useSendMpBroadcast,
} from '@/hooks/queries/mp-broadcasts';
import { CreateButton } from '@/components/toolbar-controls';
import { abortSubmit } from '@/lib/abort-submit';
import { StatusSelect } from '@/components/search-filters';
import { EditFormModal } from '@/components/EditFormModal';

/** 表单里定时发送用 DatePicker 的 Date，提交时再格式化为接口字符串 */
interface BroadcastFormValues {
  content?: string;
  mediaId?: string;
  tagId?: number;
  scheduledAt?: Date;
}

const STATUS_META: Record<MpBroadcastStatus, { label: string; color: 'grey' | 'green' | 'red' | 'orange' }> = {
  draft: { label: '草稿', color: 'grey' },
  sending: { label: '发送中', color: 'orange' },
  sent: { label: '已发送', color: 'green' },
  failed: { label: '失败', color: 'red' },
};

export default function MpBroadcastsPage() {
  const { hasPermission: can } = usePermission();
  const { accounts, currentId, setCurrentId, loading: accountsLoading } = useMpAccounts();
  const { page, pageSize, buildPagination, bind, submittedParams, handleSearch, handleReset } = useListSearch<{
    status?: MpBroadcastStatus;
  }>({ urlKey: 'list', defaults: { status: undefined }, listKey: mpBroadcastKeys.lists, resetKey: currentId });

  const listQuery = useMpBroadcastList(
    { accountId: currentId ?? 0, page, pageSize, status: submittedParams.status },
    !!currentId,
  );
  const auxQuery = useMpBroadcastAux(currentId);
  const tags = auxQuery.data?.tags ?? [];
  const materials = auxQuery.data?.materials ?? [];
  const drafts = auxQuery.data?.drafts ?? [];
  const tagMap = new Map(tags.map((t) => [t.id, t.name]));

  const [modalType, setModalType] = useState<MpBroadcastType>('text');
  const [modalTarget, setModalTarget] = useState<MpBroadcastTarget>('all');

  const [previewState, setPreviewState] = useState<{ visible: boolean; id: number | null }>({
    visible: false,
    id: null,
  });
  const [previewOpenid, setPreviewOpenid] = useState('');
  const [resultState, setResultState] = useState<{ visible: boolean; id: number | null }>({ visible: false, id: null });
  const resultQuery = useMpBroadcastResult(resultState.id, resultState.visible);

  const saveMutation = useSaveMpBroadcast();
  const sendMutation = useSendMpBroadcast();
  const previewMutation = usePreviewMpBroadcast();
  useRecoverableCommand(mpBroadcastContract.send);
  useRecoverableCommand(mpBroadcastContract.preview);
  const deleteMutation = useDeleteMpBroadcasts();
  const sendingId = sendMutation.isPending ? (sendMutation.variables?.params.id ?? null) : null;

  const modal = useEditModal<MpBroadcast, BroadcastFormValues, Partial<CreateMpBroadcastInput>>({
    save: saveMutation,
    defaults: { content: '', mediaId: '', tagId: undefined, scheduledAt: undefined },
    toValues: (record) => ({
      content: record.content ?? '',
      mediaId: record.mediaId ?? '',
      tagId: record.tagId ?? undefined,
      scheduledAt: record.scheduledAt ? new Date(record.scheduledAt) : undefined,
    }),
    beforeSave: (values, { isEdit }) => {
      if (!currentId) abortSubmit('validation');
      const payload: Partial<CreateMpBroadcastInput> = { msgType: modalType, target: modalTarget };
      if (modalType === 'text') payload.content = values.content;
      else payload.mediaId = values.mediaId;
      if (modalTarget === 'tag') payload.tagId = values.tagId;
      payload.scheduledAt = values.scheduledAt ? formatDateTimeForApi(values.scheduledAt) : null;
      return isEdit ? payload : { ...payload, accountId: currentId };
    },
    successMessage: ({ isEdit }) => (isEdit ? '更新成功' : '已创建群发草稿'),
  });

  const openCreate = () => {
    setModalType('text');
    setModalTarget('all');
    modal.openCreate();
  };
  const openEdit = (record: MpBroadcast) => {
    setModalType(record.msgType);
    setModalTarget(record.target);
    modal.openEdit(record);
  };

  const handleSend = (record: MpBroadcast) => {
    Modal.confirm({
      title: '确认发送群发？',
      content: '发送后将立即推送给目标粉丝，且不可撤回。',
      okButtonProps: { type: 'primary', theme: 'solid' },
      onOk: async () => {
        await sendMutation.mutateAsync({ params: { id: record.id } });
        Toast.success('发送成功');
      },
    });
  };

  const handlePreview = async () => {
    if (!previewState.id || !previewOpenid.trim()) {
      Toast.warning('请输入预览 openid');
      return;
    }
    await previewMutation.mutateAsync({ params: { id: previewState.id }, body: { openid: previewOpenid.trim() } });
    Toast.success('预览已发送');
    setPreviewState({ visible: false, id: null });
  };

  const openResult = (record: MpBroadcast) => {
    setResultState({ visible: true, id: record.id });
  };

  const summarize = (r: MpBroadcast): string => {
    if (r.msgType === 'text') return r.content ?? '';
    if (r.msgType === 'image') return `[图片素材] ${r.mediaId ?? ''}`;
    return `[图文素材] ${r.mediaId ?? ''}`;
  };

  const operationColumn = useCrudOperationColumn<MpBroadcast>({
    permission: 'mp:broadcast',
    edit: openEdit,
    remove: deleteMutation,
    hidden: { edit: (record) => record.status === 'sent' },
    title: '确定要删除该群发记录吗？',
    extra: (record) => [
      {
        key: 'send',
        label: '发送',
        loading: sendingId === record.id,
        hidden: record.status === 'sent' || !can('mp:broadcast:send'),
        onClick: () => handleSend(record),
      },
      {
        key: 'preview',
        label: '预览',
        hidden: !can('mp:broadcast:send'),
        onClick: () => {
          setPreviewOpenid('');
          setPreviewState({ visible: true, id: record.id });
        },
      },
      { key: 'result', label: '结果', hidden: record.status !== 'sent', onClick: () => openResult(record) },
    ],
    width: 240,
    desktopInlineKeys: ['send', 'preview', 'result', 'edit'],
    menuAriaLabel: '群发操作',
  });

  const columns = [
    {
      title: '内容类型',
      dataIndex: 'msgType',
      width: 90,
      render: (v: MpBroadcastType) => (
        <Tag type="light" color="blue">
          {MP_BROADCAST_TYPE_LABELS[v]}
        </Tag>
      ),
    },
    {
      // 文案是「全部粉丝」或「标签：<标签名>」，标签名是自由文本；
      // 原 130 定宽（可用 98）连「标签：星标用户」都装不下会折行，加宽后仍单行省略出 tooltip
      title: '群发对象',
      dataIndex: 'target',
      width: 200,
      render: (v: MpBroadcastTarget, r: MpBroadcast) =>
        renderEllipsis(
          v === 'all' ? '全部粉丝' : `标签：${r.tagId ? (tagMap.get(r.tagId) ?? `#${r.tagId}`) : EMPTY_PLACEHOLDER}`,
        ),
    },
    {
      title: '内容',
      dataIndex: 'content',
      minWidth: 260,
      render: (_: unknown, r: MpBroadcast) => renderEllipsis(summarize(r)),
    },
    dateTimeColumn('发送时间', 'sentAt'),
    createdAtColumn,
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      align: 'center' as const,
      fixed: 'right' as const,
      render: (v: MpBroadcastStatus, r: MpBroadcast) => {
        const meta = STATUS_META[v];
        const tag = (
          <Tag color={meta.color} type="light">
            {meta.label}
          </Tag>
        );
        return v === 'failed' && r.errorMsg ? <Tooltip content={r.errorMsg}>{tag}</Tooltip> : tag;
      },
    },
    operationColumn,
  ];

  const mediaOptions =
    modalType === 'image'
      ? materials.map((m) => ({ label: `${m.name}（${m.wechatMediaId}）`, value: m.wechatMediaId as string }))
      : drafts.map((d) => ({ label: `${d.title}（${d.wechatMediaId}）`, value: d.wechatMediaId as string }));

  return (
    <div className="page-container">
      <ListSearchToolbar
        keyword={
          <MpAccountSwitcher accounts={accounts} value={currentId} onChange={setCurrentId} loading={accountsLoading} />
        }
        filters={<StatusSelect items={MP_BROADCAST_STATUS_OPTIONS} {...bind('status')} />}
        onSearch={handleSearch}
        onReset={handleReset}
        create={
          <CreateButton permission="mp:broadcast:create" onClick={openCreate} disabled={!currentId}>
            新增群发
          </CreateButton>
        }
        filterTitle="群发筛选"
      />

      <MpAccountRequiredBanner loading={accountsLoading} accountCount={accounts.length} />

      <ConfigurableTable columns={columns} {...listTableProps(listQuery, { pagination: buildPagination })} />

      <EditFormModal modal={modal} title={modal.isEdit ? '编辑群发草稿' : '新增群发'} width={600}>
        <Form.Slot label="内容类型">
          <Select
            style={{ width: '100%' }}
            optionList={MP_BROADCAST_TYPE_OPTIONS}
            value={modalType}
            onChange={(v) => setModalType(v as MpBroadcastType)}
          />
        </Form.Slot>

        {modalType === 'text' ? (
          <Form.TextArea
            field="content"
            label="文本内容"
            rows={4}
            placeholder="请输入群发文本内容"
            rules={[{ required: true, message: '请输入群发文本内容' }]}
          />
        ) : (
          <Form.Select
            field="mediaId"
            label={modalType === 'image' ? '图片素材' : '图文素材'}
            style={{ width: '100%' }}
            filter
            showClear
            placeholder={modalType === 'image' ? '请选择已同步到微信的图片素材' : '请选择已推送到微信的图文草稿'}
            optionList={mediaOptions}
            rules={[{ required: true, message: '请选择素材' }]}
            emptyContent={
              modalType === 'image' ? '暂无可用图片素材（需含微信 media_id）' : '暂无可用图文草稿（需已推送到微信）'
            }
          />
        )}

        <Form.Slot label="群发对象">
          <Select
            style={{ width: '100%' }}
            value={modalTarget}
            onChange={(v) => setModalTarget(v as MpBroadcastTarget)}
            optionList={[
              { label: '全部粉丝', value: 'all' },
              { label: '指定标签', value: 'tag' },
            ]}
          />
        </Form.Slot>

        {modalTarget === 'tag' && (
          <Form.Select
            field="tagId"
            label="选择标签"
            style={{ width: '100%' }}
            filter
            showClear
            placeholder="请选择标签"
            optionList={tags.map((t) => ({ label: t.name, value: t.id }))}
            rules={[{ required: true, message: '请选择标签' }]}
            emptyContent="暂无标签，请先在「标签管理」创建并同步"
          />
        )}

        <Form.DatePicker
          field="scheduledAt"
          label="定时发送"
          type="dateTime"
          style={{ width: '100%' }}
          placeholder="留空表示立即发送（保存草稿后手动发送）"
        />
      </EditFormModal>

      <AppModal
        title="群发预览"
        visible={previewState.visible}
        confirmLoading={previewMutation.isPending}
        onOk={() => void handlePreview()}
        okText="发送预览"
        onCancel={() => setPreviewState({ visible: false, id: null })}
        width={420}
      >
        <Banner
          type="info"
          fullMode={false}
          description="预览将把该群发内容发送给指定的测试 openid（需已关注），用于发送前检查效果。"
          style={{ marginBottom: 12 }}
        />
        <Input
          value={previewOpenid}
          onChange={setPreviewOpenid}
          placeholder="输入测试粉丝 openid"
          onEnterPress={() => void handlePreview()}
        />
      </AppModal>

      <AppModal
        title="群发发送结果"
        visible={resultState.visible}
        footer={null}
        onCancel={() => setResultState({ visible: false, id: null })}
        width={420}
      >
        {resultQuery.isFetching && !resultQuery.data ? (
          <PageLoading inline />
        ) : resultQuery.data ? (
          <Descriptions
            row
            size="medium"
            data={[
              { key: '发送状态', value: resultQuery.data.msgStatus },
              { key: '目标总数', value: String(resultQuery.data.totalCount ?? EMPTY_PLACEHOLDER) },
              { key: '过滤后', value: String(resultQuery.data.filterCount ?? EMPTY_PLACEHOLDER) },
              { key: '送达数', value: String(resultQuery.data.sentCount ?? EMPTY_PLACEHOLDER) },
              { key: '失败数', value: String(resultQuery.data.errorCount ?? EMPTY_PLACEHOLDER) },
            ]}
          />
        ) : (
          <div style={{ padding: 24, textAlign: 'center', color: 'var(--semi-color-text-2)' }}>暂无数据</div>
        )}
      </AppModal>
    </div>
  );
}
