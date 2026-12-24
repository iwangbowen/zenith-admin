import { optionalEnumField, optionalNumberField, stringField, usePageSearch } from '@/lib/page-search';
/**
 * 客服工作台（运营号双向客服）
 *
 * 左侧按用户聚合的会话列表，右侧双向消息流 + 回复框。
 * 用户消息（in）靠左，频道回复（out：客服/自动回复）靠右。
 * 实时刷新：订阅 WS channel:cs-message 事件即时更新；轮询作为兜底（会话列表 30s、活动会话消息 15s）。
 * 回复框支持快捷回复（插入）与快捷回复 CRUD 管理。
 */
import PageLoading from '@/components/PageLoading';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Dropdown, Empty, Input, Select, Tag, TextArea, Toast, Typography } from '@douyinfe/semi-ui';
import {
  BarChart3,
  CheckCheck,
  MessageSquareText,
  RotateCcw,
  Search,
  Send,
  Settings,
  Tag as TagIcon,
  UserCheck,
} from 'lucide-react';
import type { ChannelConversationStatus, ChannelMessage } from '@zenith/shared/messaging';
import type { WsMessage } from '@zenith/shared/platform';
import { CHANNEL_CONVERSATION_STATUS_LABELS } from '@zenith/shared/messaging';
import DateTimeText from '@/components/DateTimeText';
import { useWebSocket } from '@/hooks/useWebSocket';
import { UserAvatar } from '@/components/UserAvatar';
import { ChannelQuickReplyDrawer } from './ChannelQuickReplyDrawer';
import { ConversationTagModal } from './ConversationTagModal';
import { ChannelCsPerformanceDrawer } from './ChannelCsPerformanceDrawer';
import {
  channelCsKeys,
  useAssignChannelConversation,
  useChannelConversationMessages,
  useChannelConversations,
  useChannelCsAgents,
  useChannelQuickReplies,
  useCsChannels,
  useReplyChannelConversation,
  useResolveChannelConversation,
} from '@/hooks/queries/channel-cs';
import { FilterSelect, StatusSelect } from '@/components/search-filters';

const { Text } = Typography;

type StatusFilter = ChannelConversationStatus | undefined;
type AssigneeFilter = 'mine' | 'unassigned' | undefined;

const STATUS_TAG_COLOR: Record<ChannelConversationStatus, 'orange' | 'blue' | 'green'> = {
  open: 'orange',
  processing: 'blue',
  resolved: 'green',
};

const EMPTY_CHANNELS: NonNullable<ReturnType<typeof useCsChannels>['data']> = [];
const EMPTY_CONVERSATIONS: NonNullable<ReturnType<typeof useChannelConversations>['data']> = [];
const EMPTY_MESSAGES: ChannelMessage[] = [];
const EMPTY_QUICK_REPLIES: NonNullable<ReturnType<typeof useChannelQuickReplies>['data']> = [];
const EMPTY_AGENTS: NonNullable<ReturnType<typeof useChannelCsAgents>['data']> = [];
const serviceSearch = {
  channelId: optionalNumberField({ integer: true, positive: true }),
  'list.status': optionalEnumField(['open', 'processing', 'resolved'] as const),
  'list.assignee': optionalEnumField(['mine', 'unassigned'] as const),
  'list.keyword': stringField(),
};

export default function ChannelCustomerServicePage() {
  const queryClient = useQueryClient();
  const { values, set: setSearch } = usePageSearch(serviceSearch);
  const { 'list.status': statusFilter, 'list.assignee': assigneeFilter, 'list.keyword': keyword } = values;
  const [activeUserId, setActiveUserId] = useState<number | null>(null);
  const [reply, setReply] = useState('');
  const [manageVisible, setManageVisible] = useState(false);
  const [keywordInput, setKeywordInput] = useState(keyword);
  const [previousKeyword, setPreviousKeyword] = useState(keyword);
  if (keyword !== previousKeyword) {
    setPreviousKeyword(keyword);
    setKeywordInput(keyword);
  }
  const [tagModalVisible, setTagModalVisible] = useState(false);
  const [performanceVisible, setPerformanceVisible] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastCountRef = useRef(0);
  const channelIdRef = useRef<number | null>(null);
  const activeUserIdRef = useRef<number | null>(null);

  const channelsQuery = useCsChannels();
  const channels = channelsQuery.data ?? EMPTY_CHANNELS;
  const channelId = values.channelId ?? channels[0]?.id ?? null;
  const agentsQuery = useChannelCsAgents();
  const agents = agentsQuery.data ?? EMPTY_AGENTS;
  const conversationParams = useMemo(
    () => ({
      status: statusFilter,
      assignee: assigneeFilter,
      keyword: keyword || undefined,
    }),
    [assigneeFilter, keyword, statusFilter],
  );
  const conversationsQuery = useChannelConversations(channelId ?? undefined, conversationParams, channelId != null);
  const conversations = conversationsQuery.data ?? EMPTY_CONVERSATIONS;
  const messagesQuery = useChannelConversationMessages(
    channelId ?? undefined,
    activeUserId ?? undefined,
    { page: 1, pageSize: 50 },
    channelId != null && activeUserId != null,
  );
  const messages = useMemo(() => [...(messagesQuery.data?.list ?? EMPTY_MESSAGES)].reverse(), [messagesQuery.data]);
  const quickRepliesQuery = useChannelQuickReplies(channelId ?? undefined, channelId != null);
  const quickReplies = quickRepliesQuery.data ?? EMPTY_QUICK_REPLIES;
  const replyMutation = useReplyChannelConversation();
  const assignMutation = useAssignChannelConversation();
  const resolveMutation = useResolveChannelConversation();
  const sending = replyMutation.isPending;
  const opLoading = assignMutation.isPending || resolveMutation.isPending;

  const activeConv = useMemo(
    () => conversations.find((c) => c.userId === activeUserId) ?? null,
    [conversations, activeUserId],
  );

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
  }, []);

  // 保持当前频道 / 会话引用，供 WS 回调读取最新值
  useEffect(() => {
    channelIdRef.current = channelId;
  }, [channelId]);
  useEffect(() => {
    activeUserIdRef.current = activeUserId;
  }, [activeUserId]);

  useEffect(() => {
    if (channelId == null) return;
    setActiveUserId(null);
    setReply('');
    lastCountRef.current = 0;
  }, [channelId]);

  useEffect(() => {
    if (messages.length !== lastCountRef.current) {
      lastCountRef.current = messages.length;
      scrollToBottom();
    }
  }, [messages, scrollToBottom]);

  // 订阅 WS：用户给运营号发消息时实时刷新
  const handleWs = useCallback(
    (wsMsg: WsMessage) => {
      if (wsMsg.type === 'channel:message-retract') {
        const cid = channelIdRef.current;
        if (cid == null || wsMsg.payload.channelId !== cid) return;
        const uid = activeUserIdRef.current;
        if (uid != null) void queryClient.invalidateQueries({ queryKey: channelCsKeys.conversationMessages(cid, uid) });
        return;
      }
      if (wsMsg.type !== 'channel:cs-message') return;
      const cid = channelIdRef.current;
      if (cid == null) return;
      if (wsMsg.payload.channelId === cid) {
        void queryClient.invalidateQueries({ queryKey: channelCsKeys.channelConversations(cid) });
        const uid = activeUserIdRef.current;
        if (uid != null) void queryClient.invalidateQueries({ queryKey: channelCsKeys.conversationMessages(cid, uid) });
      } else {
        // 其他频道有新消息：刷新会话列表更新未读角标（仅当前选中频道维度）
        void queryClient.invalidateQueries({ queryKey: channelCsKeys.channelConversations(cid) });
      }
    },
    [queryClient],
  );

  useWebSocket(handleWs);

  useEffect(() => {
    if (channelId == null || activeUserId == null) return;
    lastCountRef.current = 0;
  }, [channelId, activeUserId]);

  const handleReply = useCallback(async () => {
    const content = reply.trim();
    if (!content || sending || channelId == null || activeUserId == null) return;
    const sent = await replyMutation.mutateAsync({
      params: { id: channelId, userId: activeUserId },
      body: { content },
    });
    setReply('');
    queryClient.setQueryData(
      channelCsKeys.messages(channelId, activeUserId, { page: 1, pageSize: 50 }),
      (prev: { list: ChannelMessage[] } | undefined) => (prev ? { ...prev, list: [sent, ...prev.list] } : prev),
    );
    lastCountRef.current += 1;
    scrollToBottom();
  }, [reply, sending, channelId, activeUserId, replyMutation, queryClient, scrollToBottom]);

  const insertQuickReply = useCallback((content: string) => {
    setReply((prev) => {
      if (!prev.trim()) return content;
      return prev.endsWith('\n') ? prev + content : `${prev}\n${content}`;
    });
  }, []);

  const refreshAfterOp = useCallback(() => {
    const cid = channelIdRef.current;
    if (cid == null) return;
    void queryClient.invalidateQueries({ queryKey: channelCsKeys.channelConversations(cid) });
    const uid = activeUserIdRef.current;
    if (uid != null) void queryClient.invalidateQueries({ queryKey: channelCsKeys.conversationMessages(cid, uid) });
  }, [queryClient]);

  const handleAssign = useCallback(
    async (assigneeId: number | null) => {
      if (channelId == null || activeUserId == null || opLoading) return;
      await assignMutation.mutateAsync({ params: { id: channelId, userId: activeUserId }, body: { assigneeId } });
      Toast.success(assigneeId == null ? '已取消指派' : '已指派');
      refreshAfterOp();
    },
    [channelId, activeUserId, opLoading, assignMutation, refreshAfterOp],
  );

  const handleResolve = useCallback(async () => {
    if (channelId == null || activeUserId == null || opLoading) return;
    await resolveMutation.mutateAsync({ params: { id: channelId, userId: activeUserId } });
    Toast.success('已标记为已解决');
    refreshAfterOp();
  }, [channelId, activeUserId, opLoading, resolveMutation, refreshAfterOp]);

  const handleSearch = useCallback(() => {
    setSearch({ 'list.keyword': keywordInput.trim(), channelId: channelId ?? undefined });
    // 关键词未变时 query key 不变，不显式失效就不会真正回源刷新会话列表
    void queryClient.invalidateQueries({ queryKey: channelCsKeys.conversationsAll });
  }, [channelId, keywordInput, queryClient, setSearch]);

  return (
    <div className="page-container" style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 12 }}>
        <Text strong>运营号</Text>
        <Select
          value={channelId ?? undefined}
          onChange={(v) => setSearch({ channelId: v as number })}
          placeholder="选择运营号"
          style={{ width: 220 }}
          optionList={channels.map((c) => ({ label: c.name, value: c.id }))}
        />
        <Button
          icon={<RotateCcw size={14} />}
          loading={conversationsQuery.isFetching || (activeUserId != null && messagesQuery.isFetching)}
          onClick={() => {
            void conversationsQuery.refetch();
            if (activeUserId != null) void messagesQuery.refetch();
          }}
        >
          刷新
        </Button>
        <Button icon={<BarChart3 size={14} />} onClick={() => setPerformanceVisible(true)}>
          绩效
        </Button>
      </div>

      {channelsQuery.isLoading ? (
        <div style={{ padding: '60px 0' }}>
          <PageLoading inline />
        </div>
      ) : channels.length === 0 ? (
        <Empty description="暂无可服务的运营号" style={{ padding: 60 }} />
      ) : (
        <div
          style={{
            flex: 1,
            display: 'flex',
            minHeight: 0,
            border: '1px solid var(--semi-color-border)',
            borderRadius: 'var(--semi-border-radius-medium)',
            overflow: 'hidden',
          }}
        >
          {/* 会话列表 */}
          <div
            style={{
              width: 320,
              borderRight: '1px solid var(--semi-color-border)',
              display: 'flex',
              flexDirection: 'column',
              flexShrink: 0,
              minHeight: 0,
            }}
          >
            {/* 筛选区 */}
            <div
              style={{
                flexShrink: 0,
                padding: 10,
                borderBottom: '1px solid var(--semi-color-border)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <Input
                value={keywordInput}
                onChange={setKeywordInput}
                onEnterPress={handleSearch}
                prefix={<Search size={14} />}
                placeholder="搜索用户名 / 最后消息"
                showClear
                onClear={() => {
                  setKeywordInput('');
                  setSearch({ 'list.keyword': '' });
                }}
              />
              <div style={{ display: 'flex', gap: 8 }}>
                <StatusSelect
                  items={[
                    { label: CHANNEL_CONVERSATION_STATUS_LABELS.open, value: 'open' },
                    { label: CHANNEL_CONVERSATION_STATUS_LABELS.processing, value: 'processing' },
                    { label: CHANNEL_CONVERSATION_STATUS_LABELS.resolved, value: 'resolved' },
                  ]}
                  value={statusFilter}
                  onChange={(value: StatusFilter) =>
                    setSearch({ 'list.status': value, channelId: channelId ?? undefined })
                  }
                  style={{ flex: 1 }}
                />
                <FilterSelect
                  placeholder="全部归属"
                  items={[
                    { label: '我的', value: 'mine' },
                    { label: '未分配', value: 'unassigned' },
                  ]}
                  value={assigneeFilter}
                  onChange={(value: AssigneeFilter) =>
                    setSearch({ 'list.assignee': value, channelId: channelId ?? undefined })
                  }
                  style={{ flex: 1 }}
                />
              </div>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
              {conversationsQuery.isLoading ? (
                <PageLoading inline />
              ) : conversations.length === 0 ? (
                <Empty description="暂无会话" style={{ padding: 40 }} />
              ) : (
                conversations.map((c) => (
                  <div
                    key={c.userId}
                    onClick={() => {
                      setActiveUserId(c.userId);
                      setReply('');
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 10,
                      padding: '10px 12px',
                      cursor: 'pointer',
                      background: activeUserId === c.userId ? 'var(--semi-color-primary-light-default)' : 'transparent',
                      borderBottom: '1px solid var(--semi-color-fill-0)',
                    }}
                  >
                    <Badge count={c.unreadCount} overflowCount={99} type="danger">
                      <UserAvatar name={c.userName} avatar={c.userAvatar} size={36} />
                    </Badge>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                        <Text strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {c.userName}
                        </Text>
                        <Text type="tertiary" size="small" style={{ flexShrink: 0 }}>
                          {c.lastMessageAt.slice(5, 16)}
                        </Text>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '2px 0' }}>
                        <Tag color={STATUS_TAG_COLOR[c.status]} size="small">
                          {CHANNEL_CONVERSATION_STATUS_LABELS[c.status]}
                        </Tag>
                        {c.assigneeName ? (
                          <Text
                            type="tertiary"
                            size="small"
                            style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                          >
                            @{c.assigneeName}
                          </Text>
                        ) : (
                          <Text type="quaternary" size="small">
                            未分配
                          </Text>
                        )}
                      </div>
                      {c.tags.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 2 }}>
                          {c.tags.map((t) => (
                            <Tag key={t} size="small" color="grey">
                              {t}
                            </Tag>
                          ))}
                        </div>
                      )}
                      <Text
                        type="tertiary"
                        size="small"
                        style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      >
                        {c.lastDirection === 'out' ? '我方：' : ''}
                        {c.lastMessage}
                      </Text>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* 消息流 + 回复框 */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            {activeConv == null ? (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Empty description="选择左侧会话开始回复" />
              </div>
            ) : (
              <>
                <div
                  style={{
                    flexShrink: 0,
                    padding: '10px 16px',
                    borderBottom: '1px solid var(--semi-color-border)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <Text strong>{activeConv.userName}</Text>
                      <Tag color={STATUS_TAG_COLOR[activeConv.status]} size="small">
                        {CHANNEL_CONVERSATION_STATUS_LABELS[activeConv.status]}
                      </Tag>
                      <Text type="tertiary" size="small">
                        {activeConv.assigneeName ? `@${activeConv.assigneeName}` : '未分配'}
                      </Text>
                    </div>
                    <Text type="tertiary" size="small">
                      共 {activeConv.messageCount} 条消息
                    </Text>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                    <Dropdown
                      trigger="click"
                      position="bottomRight"
                      render={
                        <Dropdown.Menu style={{ maxHeight: 320, overflowY: 'auto' }}>
                          <Dropdown.Item
                            disabled={activeConv.assigneeId == null || opLoading}
                            onClick={() => void handleAssign(null)}
                          >
                            取消指派
                          </Dropdown.Item>
                          <Dropdown.Divider />
                          {agents.length === 0 ? (
                            <Dropdown.Item disabled>暂无可指派客服</Dropdown.Item>
                          ) : (
                            agents.map((a) => (
                              <Dropdown.Item
                                key={a.id}
                                active={activeConv.assigneeId === a.id}
                                disabled={opLoading}
                                onClick={() => void handleAssign(a.id)}
                              >
                                {a.name}
                              </Dropdown.Item>
                            ))
                          )}
                        </Dropdown.Menu>
                      }
                    >
                      <Button theme="borderless" size="small" icon={<UserCheck size={14} />}>
                        指派/转接
                      </Button>
                    </Dropdown>
                    <Button
                      theme="borderless"
                      size="small"
                      icon={<TagIcon size={14} />}
                      onClick={() => setTagModalVisible(true)}
                    >
                      标签
                    </Button>
                    {activeConv.status !== 'resolved' && (
                      <Button
                        theme="borderless"
                        size="small"
                        icon={<CheckCheck size={14} />}
                        loading={opLoading}
                        onClick={() => void handleResolve()}
                      >
                        标记解决
                      </Button>
                    )}
                  </div>
                </div>

                <div ref={scrollRef} style={{ flex: 1, overflowY: 'auto', padding: 16, minHeight: 0 }}>
                  {messagesQuery.isLoading ? (
                    <PageLoading inline />
                  ) : (
                    messages.map((m) => {
                      const isOut = m.direction === 'out';
                      if (m.isRetracted) {
                        return (
                          <div key={m.id} style={{ textAlign: 'center', marginBottom: 14 }}>
                            <Text type="tertiary" size="small">
                              该消息已撤回
                            </Text>
                          </div>
                        );
                      }
                      return (
                        <div
                          key={m.id}
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: isOut ? 'flex-end' : 'flex-start',
                            marginBottom: 14,
                          }}
                        >
                          <Text type="tertiary" size="small" style={{ marginBottom: 2 }}>
                            {isOut
                              ? m.senderUserName
                                ? `${m.senderUserName}（客服）`
                                : '自动回复'
                              : (m.senderUserName ?? '用户')}{' '}
                            · <DateTimeText value={m.createdAt} />
                          </Text>
                          <div
                            style={{
                              maxWidth: '70%',
                              padding: '8px 12px',
                              borderRadius: 'var(--semi-border-radius-medium)',
                              whiteSpace: 'pre-wrap',
                              wordBreak: 'break-word',
                              background: isOut ? 'var(--semi-color-primary)' : 'var(--semi-color-fill-0)',
                              color: isOut ? '#fff' : 'var(--semi-color-text-0)',
                            }}
                          >
                            {m.content}
                          </div>
                          {isOut && m.readByTarget != null && (
                            <Text
                              size="small"
                              style={{
                                marginTop: 2,
                                color: m.readByTarget ? 'var(--semi-color-text-2)' : 'var(--semi-color-text-3)',
                              }}
                            >
                              {m.readByTarget ? '已读' : '已送达'}
                            </Text>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>

                <div
                  style={{
                    flexShrink: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    padding: '10px 16px',
                    borderTop: '1px solid var(--semi-color-border)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Dropdown
                      trigger="click"
                      position="topLeft"
                      render={
                        <Dropdown.Menu style={{ maxHeight: 320, overflowY: 'auto', maxWidth: 360 }}>
                          {quickReplies.length === 0 ? (
                            <Dropdown.Item disabled>暂无快捷回复</Dropdown.Item>
                          ) : (
                            quickReplies.map((q) => (
                              <Dropdown.Item key={q.id} onClick={() => insertQuickReply(q.content)}>
                                <div style={{ minWidth: 0 }}>
                                  <Text
                                    strong
                                    size="small"
                                    style={{
                                      display: 'block',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    {q.title}
                                  </Text>
                                  <Text
                                    type="tertiary"
                                    size="small"
                                    style={{
                                      display: 'block',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      whiteSpace: 'nowrap',
                                      maxWidth: 320,
                                    }}
                                  >
                                    {q.content}
                                  </Text>
                                </div>
                              </Dropdown.Item>
                            ))
                          )}
                        </Dropdown.Menu>
                      }
                    >
                      <Button theme="borderless" size="small" icon={<MessageSquareText size={14} />}>
                        快捷回复
                      </Button>
                    </Dropdown>
                    <Button
                      theme="borderless"
                      size="small"
                      icon={<Settings size={14} />}
                      onClick={() => setManageVisible(true)}
                    >
                      管理快捷回复
                    </Button>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
                    <TextArea
                      value={reply}
                      onChange={setReply}
                      autosize={{ minRows: 1, maxRows: 4 }}
                      placeholder="输入回复，Enter 发送 / Shift+Enter 换行"
                      style={{ flex: 1 }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleReply();
                        }
                      }}
                    />
                    <Button
                      type="primary"
                      theme="solid"
                      icon={<Send size={14} />}
                      loading={sending}
                      disabled={!reply.trim()}
                      onClick={() => void handleReply()}
                    >
                      回复
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {channelId != null && (
        <ChannelQuickReplyDrawer
          channelId={channelId}
          channelName={channels.find((c) => c.id === channelId)?.name ?? '当前频道'}
          visible={manageVisible}
          onClose={() => setManageVisible(false)}
          onChanged={() => {
            void quickRepliesQuery.refetch();
          }}
        />
      )}

      {channelId != null && (
        <ConversationTagModal
          channelId={channelId}
          conversation={activeConv}
          visible={tagModalVisible}
          onClose={() => setTagModalVisible(false)}
          onSaved={refreshAfterOp}
        />
      )}

      <ChannelCsPerformanceDrawer visible={performanceVisible} onClose={() => setPerformanceVisible(false)} />
    </div>
  );
}
