import { mpFanSortFields } from '@zenith/shared/mp';
import { ListSearchToolbar } from '@/components/list-page';
import { Avatar, Button, Form, Modal, Space, Tag, Toast } from '@douyinfe/semi-ui';
import { RefreshCw, Ban } from 'lucide-react';
import { type MpFan, type MpFanSubscribe, type UpdateMpFanInput, mpFanContract } from '@zenith/shared/mp';
import { usePermission } from '@/hooks/usePermission';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import {
  useServerTableSort,
  dateTimeColumn,
  EMPTY_PLACEHOLDER,
  overflowTagColumn,
  renderEllipsis,
} from '../../utils/table-columns';
import { useMpAccounts } from './useMpAccounts';
import { MpAccountRequiredBanner } from './MpAccountRequiredBanner';
import { MpAccountSwitcher } from './MpAccountSwitcher';
import {
  useBlacklistMpFans,
  useCreateMpFanMember,
  useMpFanList,
  useSaveMpFan,
  useSyncMpBlacklist,
  useSyncMpFans,
  useUnblacklistMpFans,
  useUnbindMpFanMember,
} from '@/hooks/queries/mp-fans';
import { useMpTagOptions } from '@/hooks/queries/mp-tags';
import { FilterSelect } from '@/components/search-filters';
import { confirmDanger } from '@/utils/confirm';
import { useEditModal } from '@/hooks/useEditModal';
import { useListPage } from '@/hooks/useListPage';
import { EditFormModal } from '@/components/EditFormModal';
import { usePageLocation } from '@/lib/page-route-context';
import { useReplaceRouterSearchBatch } from '@/hooks/useReplaceRouterSearch';

const SEX_LABELS: Record<number, string> = { 0: '未知', 1: '男', 2: '女' };

export default function MpFansPage() {
  const { hasPermission: can } = usePermission();
  const { accounts, currentId, setCurrentId, loading: accountsLoading } = useMpAccounts();

  const tagsQuery = useMpTagOptions(currentId);
  const tags = tagsQuery.data?.list ?? [];
  const tagMap = new Map(tags.map((t) => [t.id, t.name]));
  const { sort, sortColumn, changeSort } = useServerTableSort(mpFanSortFields, { urlKey: 'list' });
  const page = useListPage({
    urlKey: 'list',
    extraQuery: sort,
    contract: mpFanContract,
    useList: useMpFanList,
    params: { accountId: currentId ?? 0 },
    enabled: !!currentId,
  });
  const { tableProps } = page;
  const { pathname } = usePageLocation();
  const replaceBatch = useReplaceRouterSearchBatch();
  const changeAccount = (id: number | null) => {
    if (id === currentId) return;
    replaceBatch(pathname, () => {
      setCurrentId(id);
      if (page.submittedParams.tagId !== undefined) page.applySearch({ ...page.submittedParams, tagId: undefined });
      else page.setDraftParams((draft) => ({ ...draft, tagId: undefined }));
    });
  };

  const syncFansMutation = useSyncMpFans();
  const syncBlacklistMutation = useSyncMpBlacklist();
  const blacklistMutation = useBlacklistMpFans();
  const unblacklistMutation = useUnblacklistMpFans();
  const saveMutation = useSaveMpFan();
  const createMemberMutation = useCreateMpFanMember();
  const unbindMemberMutation = useUnbindMpFanMember();
  const syncing = syncFansMutation.isPending || syncBlacklistMutation.isPending;
  const fanModal = useEditModal<MpFan, Partial<UpdateMpFanInput>>({
    save: saveMutation,
    toValues: (fan) => ({ remark: fan.remark ?? '', tagIds: fan.tagIds }),
    beforeSave: (values) => ({ remark: values.remark ?? '', tagIds: values.tagIds ?? [] }),
    successMessage: () => '保存成功',
    labelWidth: 72,
  });

  const handleSync = async () => {
    if (!currentId) return;
    const data = await syncFansMutation.mutateAsync({ body: { accountId: currentId } });
    Toast.success(`同步完成：共处理 ${data.synced ?? 0} 个粉丝`);
  };

  const handleBlacklist = async (record: MpFan) => {
    if (!currentId) return;
    const input = { body: { accountId: currentId, openids: [record.openid] } };
    await (record.blacklisted ? unblacklistMutation.mutateAsync(input) : blacklistMutation.mutateAsync(input));
    Toast.success(record.blacklisted ? '已移出黑名单' : '已拉黑');
  };

  const handleSyncBlacklist = async () => {
    if (!currentId) return;
    const data = await syncBlacklistMutation.mutateAsync({ body: { accountId: currentId } });
    Toast.success(`黑名单同步完成：共 ${data.synced ?? 0} 个`);
  };

  const handleCreateMember = async (record: MpFan) => {
    await createMemberMutation.mutateAsync({ params: { id: record.id } });
    Toast.success('会员已创建并绑定');
  };

  const handleUnbindMember = async (record: MpFan) => {
    await unbindMemberMutation.mutateAsync({ params: { id: record.id } });
    Toast.success('已解绑会员');
  };

  const confirmUnbindMember = (record: MpFan) => {
    confirmDanger({
      title: '确定解绑该粉丝的会员？',
      onOk: () => handleUnbindMember(record),
    });
  };

  const confirmBlacklist = (record: MpFan) => {
    Modal.confirm({
      title: record.blacklisted ? '移出黑名单？' : '确定拉黑该粉丝？',
      okButtonProps: record.blacklisted ? undefined : { type: 'danger', theme: 'solid' },
      onOk: () => handleBlacklist(record),
    });
  };

  const columns = [
    {
      title: '粉丝',
      dataIndex: 'nickname',
      ...sortColumn('nickname'),
      width: 200,
      render: (v: string | null, record: MpFan) => (
        <Space>
          <Avatar size="extra-small" src={record.avatar ?? undefined} color="blue">
            {(v ?? '?').slice(0, 1)}
          </Avatar>
          <span>{v || '（未命名）'}</span>
        </Space>
      ),
    },
    { title: 'openid', dataIndex: 'openid', width: 200, render: renderEllipsis },
    { title: '性别', dataIndex: 'sex', width: 70, render: (v: number) => SEX_LABELS[v] ?? '未知' },
    {
      title: '地区',
      dataIndex: 'province',
      width: 140,
      render: (_: unknown, r: MpFan) => [r.province, r.city].filter(Boolean).join(' ') || EMPTY_PLACEHOLDER,
    },
    overflowTagColumn<MpFan>({
      title: '标签',
      dataIndex: 'tagIds',
      width: 200,
      contentWidth: 168,
      getItems: (ids) =>
        ((ids as number[] | undefined) ?? []).map((id) => ({
          key: id,
          label: tagMap.get(id) ?? `#${id}`,
        })),
      tagColor: 'light-blue',
      tagSize: 'small',
      popoverWidth: 200,
    }),
    { title: '备注', dataIndex: 'remark', minWidth: 140, render: renderEllipsis },
    { ...dateTimeColumn('关注时间', 'subscribeTime'), ...sortColumn('subscribeTime') },
    {
      title: '会员',
      dataIndex: 'memberId',
      width: 130,
      align: 'center' as const,
      render: (v: number | null) =>
        v ? (
          <Tag color="green" type="light">
            已绑定 #{v}
          </Tag>
        ) : (
          <Tag color="grey" type="light">
            未绑定
          </Tag>
        ),
    },
    overflowTagColumn<MpFan>({
      title: '关注状态',
      dataIndex: 'subscribe',
      width: 140,
      fixed: 'right',
      contentWidth: 108,
      getItems: (v, r) => [
        {
          key: 'subscribe',
          label: (v as MpFanSubscribe) === 'subscribed' ? '已关注' : '已取关',
          color: (v as MpFanSubscribe) === 'subscribed' ? 'green' : 'grey',
        },
        ...(r.blacklisted ? [{ key: 'blacklisted', label: '黑名单', color: 'red' as const }] : []),
      ],
      tagSize: 'small',
    }),
    createOperationColumn<MpFan>({
      width: 280,
      desktopInlineKeys: ['edit', 'member', 'blacklist'],
      menuAriaLabel: '粉丝操作',
      actions: (record) => [
        { key: 'edit', label: '编辑', hidden: !can('mp:fan:update'), onClick: () => fanModal.openEdit(record) },
        {
          key: 'member',
          label: record.memberId ? '解绑会员' : '创建会员',
          danger: !!record.memberId,
          hidden: !can('mp:fan:bind'),
          onClick: () => (record.memberId ? confirmUnbindMember(record) : void handleCreateMember(record)),
        },
        {
          key: 'blacklist',
          label: record.blacklisted ? '移出黑名单' : '拉黑',
          danger: !record.blacklisted,
          hidden: !can('mp:fan:blacklist'),
          onClick: () => confirmBlacklist(record),
        },
      ],
    }),
  ];

  const syncButton = can('mp:fan:sync') ? (
    <Button icon={<RefreshCw size={14} />} loading={syncing} disabled={!currentId} onClick={() => void handleSync()}>
      同步粉丝
    </Button>
  ) : null;
  const blacklistButton = can('mp:fan:blacklist') ? (
    <Button icon={<Ban size={14} />} loading={syncing} disabled={!currentId} onClick={() => void handleSyncBlacklist()}>
      同步黑名单
    </Button>
  ) : null;
  const syncActions =
    syncButton || blacklistButton ? (
      <>
        {syncButton}
        {blacklistButton}
      </>
    ) : null;

  return (
    <div className="page-container">
      <ListSearchToolbar
        page={page}
        filters={['keyword', 'subscribe', 'tagId', 'blacklisted']}
        overrides={{
          tagId: (p) => (
            <FilterSelect
              placeholder="全部标签"
              items={tags.map((t) => ({ label: t.name, value: t.id }))}
              {...p.bind('tagId')}
              width={150}
              filter
            />
          ),
        }}
        extraFilters={
          <MpAccountSwitcher accounts={accounts} value={currentId} onChange={changeAccount} loading={accountsLoading} />
        }
        actions={syncActions}
        filterTitle="粉丝筛选"
        actionTitle="粉丝操作"
      />

      <MpAccountRequiredBanner loading={accountsLoading} accountCount={accounts.length} />

      <ConfigurableTable columns={columns} onChange={(change) => changeSort(change, page.resetPage)} {...tableProps} />

      <EditFormModal modal={fanModal} title="编辑粉丝" width={520}>
        <Form.Input field="remark" label="备注" placeholder="请输入备注（最多128字）" maxLength={128} />
        <Form.Select
          field="tagIds"
          label="标签"
          multiple
          style={{ width: '100%' }}
          maxTagCount={2}
          showRestTagsPopover
          placeholder="为该粉丝选择标签"
          optionList={tags.map((t) => ({ label: t.name, value: t.id }))}
        />
      </EditFormModal>
    </div>
  );
}
