import { useState } from 'react';
import { useRouter } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { AppModal } from '@/components/AppModal';
import {
  Button,
  Tag,
  Space,
  Tabs,
  TabPane,
  Toast,
  Empty,
  Badge,
  Spin,
  Typography,
  List,
  Checkbox,
} from '@douyinfe/semi-ui';
import { usePagination } from '@/hooks/usePagination';
import { CheckCheck, ChevronLeft, ChevronRight, ArrowUpRight } from 'lucide-react';
import type { InAppMessage } from '@zenith/shared/messaging';
import SemanticStatus from '@/components/SemanticStatus';
import DateTimeText from '@/components/DateTimeText';
import { BatchDeleteButton, RefreshButton } from '@/components/toolbar-controls';
import { emptyIllustration } from '@/components/EmptyIllustration';
import { SearchToolbar } from '@/components/SearchToolbar';
import { ListPagination } from '@/components/ListPagination';
import { confirmAndDelete } from '@/components/list-page';
import {
  inboxKeys,
  useBatchDeleteInboxMessages,
  useBatchMarkInboxMessagesRead,
  useDeleteInboxMessage,
  useInboxList,
  useInboxMessageDetail,
  useMarkAllInboxMessagesRead,
  useMarkInboxMessageRead,
} from '@/hooks/queries/inbox';
import { useMyInAppMessageUnreadCount } from '@/hooks/queries/in-app-messages';

import { useUrlTabState } from '@/hooks/useUrlTabState';

const { Text } = Typography;

export default function InboxPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { page, pageSize, setPage, buildPagination } = usePagination({ urlKey: 'list' });
  const [activeTab, setActiveTab] = useUrlTabState(['all', 'unread', 'read'] as const, 'all');

  const [selected, setSelected] = useState<InAppMessage | null>(null);
  const [selectedIndex, setSelectedIndex] = useState<number>(-1);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  let isRead: boolean | undefined;
  if (activeTab === 'unread') isRead = false;
  else if (activeTab === 'read') isRead = true;

  const listParams = { page, pageSize, isRead };
  const listQuery = useInboxList(listParams);
  const list = listQuery.data?.list ?? [];
  const total = listQuery.data?.total ?? 0;
  const pagination = buildPagination(total);
  const detailQuery = useInboxMessageDetail(selected?.id, selected !== null);
  let selectedMessage = selected;
  if (selected && detailQuery.data) {
    selectedMessage = { ...detailQuery.data, isRead: true };
  }
  const markReadMutation = useMarkInboxMessageRead();
  const markAllReadMutation = useMarkAllInboxMessagesRead();
  const deleteMutation = useDeleteInboxMessage();
  const batchReadMutation = useBatchMarkInboxMessagesRead();
  const batchDeleteMutation = useBatchDeleteInboxMessages();
  const loading = listQuery.isFetching;
  const detailLoading = detailQuery.isFetching;
  const markAllLoading = markAllReadMutation.isPending;

  const openMessage = async (item: InAppMessage, index?: number) => {
    if (!item.isRead) {
      await markReadMutation.mutateAsync({ params: { id: item.id } });
      queryClient.setQueryData(inboxKeys.list(listParams), (old: typeof listQuery.data) =>
        old ? { ...old, list: old.list.map((n) => (n.id === item.id ? { ...n, isRead: true } : n)) } : old,
      );
    }
    // 有深链的站内信也在弹窗里读正文，跳转走详情弹窗里的按钮（顶栏弹窗才是直接跳转）
    setSelectedIndex(index ?? list.findIndex((n) => n.id === item.id));
    setSelected({ ...item, isRead: true });
  };

  const handlePrev = () => {
    if (selectedIndex > 0) void openMessage(list[selectedIndex - 1], selectedIndex - 1);
  };

  const handleNext = () => {
    if (selectedIndex < list.length - 1) void openMessage(list[selectedIndex + 1], selectedIndex + 1);
  };

  const handleMarkAllRead = async () => {
    await markAllReadMutation.mutateAsync({ body: {} });
    Toast.success('已全部标记为已读');
    setPage(1);
  };

  const handleDelete = (id: number) => {
    confirmAndDelete({
      title: '确定要删除吗？',
      run: () => deleteMutation.mutateAsync({ params: { id } }),
      successMessage: '已删除',
      onDeleted: () => setSelectedIds((prev) => prev.filter((x) => x !== id)),
    });
  };

  const handleBatchRead = async () => {
    await batchReadMutation.mutateAsync({ body: { ids: selectedIds } });
    setSelectedIds([]);
    Toast.success('已标记为已读');
  };

  const handleBatchDelete = () => {
    confirmAndDelete({
      title: `确定要删除选中的 ${selectedIds.length} 条站内信吗？`,
      run: () => batchDeleteMutation.mutateAsync({ body: { ids: selectedIds } }),
      successMessage: '已删除',
      onDeleted: () => setSelectedIds([]),
    });
  };

  const handleTabChange = (key: string) => {
    setActiveTab(key as 'all' | 'unread' | 'read');
    setSelectedIds([]);
    setPage(1);
  };

  const unreadCount = useMyInAppMessageUnreadCount().data ?? 0;
  const allSelected = list.length > 0 && list.every((n) => selectedIds.includes(n.id));
  // 详情弹窗的跳转目标：有深链（如待办提醒、空间接管）才出现「前往处理」按钮
  const selectedLink = selectedMessage?.link ?? null;

  const toggleSelect = (id: number, checked: boolean) => {
    setSelectedIds((prev) => (checked ? [...prev, id] : prev.filter((x) => x !== id)));
  };

  const renderInboxContent = (tab: 'all' | 'unread' | 'read') => (
    <>
      <SearchToolbar>
        {selectedIds.length > 0 && tab !== 'read' && (
          <Button
            icon={<CheckCheck size={14} />}
            loading={batchReadMutation.isPending}
            onClick={() => void handleBatchRead()}
          >
            标记已读 ({selectedIds.length})
          </Button>
        )}
        {selectedIds.length > 0 && (
          <BatchDeleteButton
            count={selectedIds.length}
            onClick={handleBatchDelete}
            loading={batchDeleteMutation.isPending}
          />
        )}
        {tab !== 'read' && (
          <Button type="primary" icon={<CheckCheck size={14} />} loading={markAllLoading} onClick={handleMarkAllRead}>
            全部标记为已读
          </Button>
        )}
        <RefreshButton onClick={() => void listQuery.refetch()} loading={loading} />
      </SearchToolbar>

      {list.length === 0 && !loading ? (
        <Empty
          {...emptyIllustration('Idle', 120)}
          description={(() => {
            if (tab === 'unread') return '暂无未读站内信';
            if (tab === 'read') return '暂无已读站内信';
            return '暂无站内信';
          })()}
          style={{ padding: '48px 0' }}
        />
      ) : (
        <>
          <List
            size="small"
            loading={loading}
            dataSource={list}
            header={
              <Checkbox
                checked={allSelected}
                indeterminate={selectedIds.length > 0 && !allSelected}
                onChange={(e) => setSelectedIds(e.target.checked ? list.map((n) => n.id) : [])}
              >
                全选{selectedIds.length > 0 ? `（已选 ${selectedIds.length} 条）` : ''}
              </Checkbox>
            }
            renderItem={(item: InAppMessage, index: number) => (
              <List.Item
                key={item.id}
                style={{ cursor: 'pointer', opacity: item.isRead ? 0.7 : 1 }}
                onClick={() => void openMessage(item, index)}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%', minWidth: 0 }}>
                  <span
                    role="none"
                    style={{ display: 'inline-flex', flexShrink: 0 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Checkbox
                      checked={selectedIds.includes(item.id)}
                      onChange={(e) => toggleSelect(item.id, Boolean(e.target.checked))}
                    />
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      {!item.isRead && <Badge dot style={{ flexShrink: 0 }} />}
                      <Text
                        strong={!item.isRead}
                        style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                      >
                        {item.title}
                      </Text>
                      <SemanticStatus status={item.type} />
                      {item.link && (
                        <span
                          title="该站内信关联业务页面，可在详情中跳转"
                          style={{ display: 'inline-flex', flexShrink: 0, color: 'var(--semi-color-primary)' }}
                        >
                          <ArrowUpRight size={13} />
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 12,
                        fontSize: 12,
                        marginTop: 2,
                        minWidth: 0,
                      }}
                    >
                      {item.content && (
                        <span
                          style={{
                            color: 'var(--semi-color-text-2)',
                            minWidth: 0,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.content}
                        </span>
                      )}
                      <span style={{ color: 'var(--semi-color-text-3)', marginLeft: 'auto', flexShrink: 0 }}>
                        {item.senderName ?? '系统'} · <DateTimeText value={item.createdAt} />
                      </span>
                    </div>
                  </div>
                  <Button
                    theme="borderless"
                    type="danger"
                    size="small"
                    style={{ flexShrink: 0 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDelete(item.id);
                    }}
                  >
                    删除
                  </Button>
                </div>
              </List.Item>
            )}
          />
          <ListPagination
            pagination={{
              ...pagination,
              onPageChange: (p) => {
                pagination.onPageChange(p);
                setSelectedIds([]);
              },
              onPageSizeChange: (size) => {
                pagination.onPageSizeChange(size);
                setSelectedIds([]);
              },
            }}
          />
        </>
      )}
    </>
  );

  return (
    <div className="page-container page-tabs-page">
      <Tabs collapsible="auto" activeKey={activeTab} onChange={handleTabChange} type="line" lazyRender keepDOM={false}>
        <TabPane tab="全部" itemKey="all">
          {renderInboxContent('all')}
        </TabPane>
        <TabPane
          tab={
            <Space spacing={4}>
              <span>未读</span>
              {unreadCount > 0 && (
                <Tag color="red" size="small">
                  {unreadCount}
                </Tag>
              )}
            </Space>
          }
          itemKey="unread"
        >
          {renderInboxContent('unread')}
        </TabPane>
        <TabPane tab="已读" itemKey="read">
          {renderInboxContent('read')}
        </TabPane>
      </Tabs>

      <AppModal
        title={selectedMessage?.title ?? ''}
        visible={selectedMessage !== null}
        onCancel={() => setSelected(null)}
        footer={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <Space>
              <Button icon={<ChevronLeft size={14} />} disabled={selectedIndex <= 0} onClick={handlePrev}>
                上一条
              </Button>
              <Button
                icon={<ChevronRight size={14} />}
                iconPosition="right"
                disabled={selectedIndex < 0 || selectedIndex >= list.length - 1}
                onClick={handleNext}
              >
                下一条
              </Button>
            </Space>
            <Space>
              {selectedIndex >= 0 && (
                <Text type="tertiary" size="small">{`${selectedIndex + 1} / ${list.length}`}</Text>
              )}
              {selectedLink && (
                <Button
                  type="primary"
                  onClick={() => {
                    const target = selectedLink.trim();
                    if (!target) return;
                    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) {
                      window.location.assign(target);
                      return;
                    }
                    void router.navigate({ href: target }).catch(() => {});
                  }}
                >
                  前往处理
                </Button>
              )}
              <Button onClick={() => setSelected(null)}>关闭</Button>
            </Space>
          </div>
        }
        width={640}
        closeOnEsc
      >
        <Spin spinning={detailLoading} tip="加载中..." size="small">
          {selectedMessage && (
            <div>
              <div style={{ marginBottom: 12, color: 'var(--semi-color-text-3)', fontSize: 12 }}>
                <SemanticStatus status={selectedMessage.type} /> {selectedMessage.senderName ?? '系统'} ·{' '}
                <DateTimeText value={selectedMessage.createdAt} />
              </div>
              <div style={{ lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>{selectedMessage.content}</div>
            </div>
          )}
        </Spin>
      </AppModal>
    </div>
  );
}
