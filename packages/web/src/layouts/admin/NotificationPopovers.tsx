import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { Badge, Button, Empty, List, Popover, Tooltip, Typography } from '@douyinfe/semi-ui';
import { Bell, Megaphone } from 'lucide-react';
import type { AdminNavigate } from './navigation';
import type { InAppMessage, Announcement } from '@zenith/shared/messaging';
import DateTimeText from '@/components/DateTimeText';
import SemanticStatus from '@/components/SemanticStatus';
import { emptyIllustration } from '@/components/EmptyIllustration';
import { useHeaderPopupTrigger } from '@/hooks/useHeaderPopupTrigger';

const HOVER_DELAYS = { enter: 200, leave: 300 } as const;

interface NotificationItem {
  id: number;
  title: string;
  isRead: boolean;
}

interface NotificationPopoverProps<T extends NotificationItem> {
  visible: boolean;
  setVisible: Dispatch<SetStateAction<boolean>>;
  /** 弹层打开时拉取最新列表 */
  onOpen: () => void;
  title: string;
  emptyText: string;
  items: T[];
  /** 列表项摘要文本（公告为去 HTML 后的正文，站内信为原文） */
  summaryOf: (item: T) => string;
  labelOf?: (item: T) => ReactNode;
  /** 列表项时间（原始值，由 DateTimeText 按偏好渲染） */
  timeOf: (item: T) => string | null | undefined;
  /** 点击列表项：标记已读、跳转 / 打开详情由调用方决定；弹层会先关闭 */
  onItemClick: (item: T) => void;
  /**
   * 只标记单条已读，不关闭弹层、不跳转。
   * 条目点击本身承担「打开详情」语义，带深链的消息点了就跳走，
   * 用户想清掉红点却不必打开时走这个动作。缺省则不渲染该按钮。
   */
  onMarkRead?: (item: T) => void;
  /** 一键全部已读；缺省则不渲染 */
  onMarkAllRead?: () => void;
  markAllReadLoading?: boolean;
  viewAllPath: string;
  unreadCount: number;
  navigate: AdminNavigate;
  icon: ReactNode;
  iconTitle: string;
  actionClassName: string;
}

/** 顶栏通知类悬浮弹层的公共壳：标题 → 列表 / 空态 → 「查看全部」，公告与站内信只差数据与点击行为 */
function NotificationPopover<T extends NotificationItem>({
  visible,
  setVisible,
  onOpen,
  title,
  emptyText,
  items,
  summaryOf,
  labelOf,
  timeOf,
  onItemClick,
  onMarkRead,
  onMarkAllRead,
  markAllReadLoading,
  viewAllPath,
  unreadCount,
  navigate,
  icon,
  iconTitle,
  actionClassName,
}: Readonly<NotificationPopoverProps<T>>) {
  const { popupKey, popupProps, triggerProps, tooltipEnabled } = useHeaderPopupTrigger({
    visible,
    setVisible,
    onOpen,
    hoverDelays: HOVER_DELAYS,
  });
  return (
    <Popover
      key={popupKey}
      {...popupProps}
      position="bottomRight"
      showArrow
      content={
        <div style={{ width: 360, maxHeight: 440, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <div className="notification-popover__header">
            <span>{title}</span>
            {onMarkAllRead && unreadCount > 0 && (
              <Button
                theme="borderless"
                size="small"
                type="tertiary"
                loading={markAllReadLoading}
                onClick={onMarkAllRead}
              >
                全部已读
              </Button>
            )}
          </div>
          {items.length === 0 ? (
            <Empty {...emptyIllustration('Idle', 80)} description={emptyText} style={{ padding: '24px 0' }} />
          ) : (
            <List
              className="notification-popover__list"
              style={{ overflow: 'auto', maxHeight: 340 }}
              dataSource={items}
              renderItem={(item: T) => (
                <List.Item
                  key={item.id}
                  className="notification-popover__item"
                  style={{ padding: '10px 16px', cursor: 'pointer', opacity: item.isRead ? 0.55 : 1 }}
                  onClick={() => {
                    setVisible(false);
                    onItemClick(item);
                  }}
                  header={null}
                  main={
                    <div>
                      <div className="notification-popover__title-row">
                        <Typography.Text strong className="notification-popover__title" title={item.title}>
                          {item.title}
                        </Typography.Text>
                        {labelOf?.(item)}
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: 'var(--semi-color-text-2)',
                          margin: '3px 0 4px',
                          maxHeight: 40,
                          overflow: 'hidden',
                          lineHeight: 1.5,
                        }}
                      >
                        {summaryOf(item)}
                      </div>
                      <div className="notification-popover__time-row">
                        <Typography.Text style={{ fontSize: 11, color: 'var(--semi-color-text-3)' }}>
                          <DateTimeText value={timeOf(item)} />
                        </Typography.Text>
                        <span className="notification-popover__read-slot">
                          {item.isRead ? (
                            <Typography.Text className="notification-popover__read-state">已读</Typography.Text>
                          ) : onMarkRead ? (
                            <Button
                              theme="borderless"
                              size="small"
                              className="notification-popover__mark-read"
                              aria-label="标为已读"
                              title="标为已读"
                              // 阻止冒泡：条目 onClick 会关闭弹层并跳转，与「只标已读」的语义冲突
                              onClick={(e) => {
                                e.stopPropagation();
                                onMarkRead(item);
                              }}
                            >
                              标为已读
                            </Button>
                          ) : null}
                        </span>
                      </div>
                    </div>
                  }
                />
              )}
            />
          )}
          <div style={{ padding: '8px 16px', borderTop: '1px solid var(--semi-color-border)', textAlign: 'center' }}>
            <Button
              theme="borderless"
              type="primary"
              size="small"
              onClick={() => {
                setVisible(false);
                navigate(viewAllPath);
              }}
            >
              查看全部
            </Button>
          </div>
        </div>
      }
    >
      <div
        className={`admin-header-action ${actionClassName}`}
        style={{ display: 'inline-flex', cursor: 'pointer' }}
        tabIndex={-1}
        {...triggerProps}
      >
        <Badge dot={unreadCount > 0} className="admin-notify-badge" style={{ zIndex: 1 }}>
          <Tooltip content={iconTitle} position="bottom" clickTriggerToHide condition={tooltipEnabled}>
            <button type="button" className="admin-theme-btn" aria-label={iconTitle}>
              {icon}
            </button>
          </Tooltip>
        </Badge>
      </div>
    </Popover>
  );
}

// 公告悬浮弹层（顶栏喇叭图标）
export function AnnouncementPopover({
  announcementPopVisible,
  setAnnouncementPopVisible,
  fetchRecentAnnouncements,
  recentAnnouncements,
  markAnnouncementAsRead,
  markAllAnnouncementsAsRead,
  markAllReadPending,
  setSelectedAnnouncement,
  announcementUnreadCount,
  navigate,
}: Readonly<{
  announcementPopVisible: boolean;
  setAnnouncementPopVisible: Dispatch<SetStateAction<boolean>>;
  fetchRecentAnnouncements: () => void;
  recentAnnouncements: (Announcement & { isRead: boolean })[];
  markAnnouncementAsRead: (id: number) => void;
  markAllAnnouncementsAsRead: () => void;
  markAllReadPending: boolean;
  setSelectedAnnouncement: Dispatch<SetStateAction<Announcement | null>>;
  announcementUnreadCount: number;
  navigate: AdminNavigate;
}>) {
  return (
    <NotificationPopover
      visible={announcementPopVisible}
      setVisible={setAnnouncementPopVisible}
      onOpen={fetchRecentAnnouncements}
      title="最新公告"
      emptyText="暂无公告"
      items={recentAnnouncements}
      summaryOf={(item) => item.content.replace(/<[^>]*>/g, '')}
      timeOf={(item) => item.publishTime ?? item.createdAt}
      onItemClick={(item) => {
        if (!item.isRead) markAnnouncementAsRead(item.id);
        setSelectedAnnouncement(item);
      }}
      onMarkRead={(item) => markAnnouncementAsRead(item.id)}
      onMarkAllRead={markAllAnnouncementsAsRead}
      markAllReadLoading={markAllReadPending}
      viewAllPath="/announcements"
      unreadCount={announcementUnreadCount}
      navigate={navigate}
      icon={<Megaphone size={16} strokeWidth={1.5} />}
      iconTitle="公告中心"
      actionClassName="admin-header-action--announce"
    />
  );
}

// 站内信悬浮弹层（顶栏铃铛图标）
export function MessagePopover({
  messagePopVisible,
  setMessagePopVisible,
  fetchInAppMessages,
  inAppMessages,
  markAsRead,
  markAllAsRead,
  markAllReadPending,
  setSelectedMessage,
  unreadCount,
  navigate,
}: Readonly<{
  messagePopVisible: boolean;
  setMessagePopVisible: Dispatch<SetStateAction<boolean>>;
  fetchInAppMessages: () => void;
  inAppMessages: InAppMessage[];
  markAsRead: (id: number) => void;
  markAllAsRead: () => void;
  markAllReadPending: boolean;
  setSelectedMessage: Dispatch<SetStateAction<InAppMessage | null>>;
  unreadCount: number;
  navigate: AdminNavigate;
}>) {
  return (
    <NotificationPopover
      visible={messagePopVisible}
      setVisible={setMessagePopVisible}
      onOpen={fetchInAppMessages}
      title="最新站内信"
      emptyText="暂无站内信"
      items={inAppMessages}
      summaryOf={(item) => item.content}
      labelOf={(item) => <SemanticStatus status={item.type} />}
      timeOf={(item) => item.createdAt}
      onItemClick={(item) => {
        if (!item.isRead) markAsRead(item.id);
        // 带深链的消息（如待办提醒）直接跳转对应页面并自动弹出详情
        if (item.link) navigate(item.link);
        else setSelectedMessage(item);
      }}
      onMarkRead={(item) => markAsRead(item.id)}
      onMarkAllRead={markAllAsRead}
      markAllReadLoading={markAllReadPending}
      viewAllPath="/inbox"
      unreadCount={unreadCount}
      navigate={navigate}
      icon={<Bell size={16} strokeWidth={1.5} />}
      iconTitle="站内信"
      actionClassName="admin-header-action--message"
    />
  );
}
