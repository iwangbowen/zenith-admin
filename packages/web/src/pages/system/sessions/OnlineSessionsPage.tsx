import { useMemo } from 'react';
import { RadioGroup, Radio, Space, Toast, Typography } from '@douyinfe/semi-ui';
import { onlineSessionSortFields, sessionContract, type OnlineSession } from '@zenith/shared/identity';
import { TOKEN_KEY } from '@zenith/shared/core';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { usePermission } from '@/hooks/usePermission';
import ConfigurableTable from '@/components/ConfigurableTable';
import OverflowTagList, { type OverflowTagItem } from '@/components/OverflowTagList';
import { ListSearchToolbar } from '@/components/list-page';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { SessionClientTag } from '@/components/SessionClientTag';
import { copyableNoColumn, dateTimeColumn, renderEllipsis, useServerTableSort } from '../../../utils/table-columns';
import { useForceLogoutSession, useForceLogoutUserSessions, useSessionList } from '@/hooks/queries/sessions';
import { confirmDanger } from '@/utils/confirm';
import { useListPage } from '@/hooks/useListPage';

export default function OnlineSessionsPage() {
  const { hasPermission } = usePermission();
  const { sort, sortColumn, changeSort } = useServerTableSort(onlineSessionSortFields, { urlKey: 'list' });
  const page = useListPage({
    urlKey: 'list',
    contract: sessionContract,
    useList: useSessionList,
    extraQuery: sort,
    table: { rowKey: 'tokenId', empty: '暂无在线用户' },
  });
  const { tableProps } = page;

  const forceLogoutMutation = useForceLogoutSession();
  const forceLogoutUserMutation = useForceLogoutUserSessions();

  // 从本地 JWT 解码当前会话 tokenId（jti），无需额外请求
  const currentTokenId = useMemo<string | null>(() => {
    try {
      const token = localStorage.getItem(TOKEN_KEY);
      if (!token) return null;
      const payload = JSON.parse(atob(token.split('.')[1]));
      return typeof payload.jti === 'string' ? payload.jti : null;
    } catch {
      return null;
    }
  }, []);

  const handleForceLogout = (record: OnlineSession) => {
    // 模式引用，Modal.confirm 内部无法直接读 state，改用 ref
    let logoutMode: 'single' | 'all' = 'single';

    confirmDanger({
      title: '强制下线',
      content: (
        <Space vertical align="start" style={{ width: '100%' }}>
          <Typography.Text>
            用户：{record.username}（{record.nickname}）
          </Typography.Text>
          <RadioGroup
            defaultValue="single"
            onChange={(e) => {
              logoutMode = e.target.value as 'single' | 'all';
            }}
          >
            <Radio value="single">仅下线此会话</Radio>
            <Radio value="all">下线该用户全部会话</Radio>
          </RadioGroup>
        </Space>
      ),
      onOk: async () => {
        if (logoutMode === 'all') await forceLogoutUserMutation.mutateAsync({ params: { id: record.userId } });
        else await forceLogoutMutation.mutateAsync({ params: { tokenId: record.tokenId } });
        Toast.success(logoutMode === 'all' ? '已强制下线全部会话' : '已强制下线');
      },
    });
  };

  const columns: ColumnProps<OnlineSession>[] = [
    {
      title: '用户名',
      dataIndex: 'username',
      width: 180,
      render: (v: string, record: OnlineSession) => {
        const sessionTags: OverflowTagItem[] = [
          ...(record.tokenId === currentTokenId ? [{ key: 'current', label: '当前会话', color: 'blue' as const }] : []),
          ...(record.impersonatorName
            ? [{ key: 'impersonated', label: `由 ${record.impersonatorName} 模拟`, color: 'orange' as const }]
            : []),
        ];
        return (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <Typography.Text ellipsis={{ showTooltip: true }} style={{ flex: 1, minWidth: 0 }}>
              {v}
            </Typography.Text>
            {sessionTags.length > 0 && (
              <div style={{ minWidth: 0, maxWidth: 130 }}>
                <OverflowTagList items={sessionTags} contentWidth="100%" tagSize="small" />
              </div>
            )}
          </div>
        );
      },
    },
    { title: '昵称', dataIndex: 'nickname', minWidth: 180, render: renderEllipsis },
    { title: '部门', dataIndex: 'departmentName', minWidth: 160, render: renderEllipsis },
    copyableNoColumn<OnlineSession>('Token', 'tokenId'),
    {
      title: '终端',
      dataIndex: 'client',
      width: 110,
      render: (v: OnlineSession['client']) => <SessionClientTag client={v} />,
    },
    { title: 'IP 地址', dataIndex: 'ip', width: 140, render: renderEllipsis },
    { title: '登录地点', dataIndex: 'location', width: 180, render: renderEllipsis },
    { title: '浏览器', dataIndex: 'browser', width: 160, render: renderEllipsis },
    { title: '操作系统', dataIndex: 'os', width: 160, render: renderEllipsis },
    { ...dateTimeColumn('登录时间', 'loginAt'), ...sortColumn('loginAt') },
    { ...dateTimeColumn('最近活跃', 'lastActiveAt'), ...sortColumn('lastActiveAt') },
    createOperationColumn<OnlineSession>({
      width: 120,
      actions: (record) => [
        {
          key: 'force-logout',
          label: '强制下线',
          danger: true,
          hidden: !hasPermission('system:session:forceLogout'),
          onClick: () => handleForceLogout(record),
        },
      ],
    }),
  ];

  return (
    <div className="page-container">
      <ListSearchToolbar page={page} filters={['keyword', 'client']} actionTitle="会话操作" />

      <ConfigurableTable<OnlineSession>
        columns={columns}
        onChange={(change) => changeSort(change, page.resetPage)}
        {...tableProps}
      />
    </div>
  );
}
