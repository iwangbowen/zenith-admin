/** 会话并发策略说明与在线设备列表（原 ProfilePage.tsx 内嵌）。 */
import { Banner, Button, List as SemiList, Tag, Typography } from '@douyinfe/semi-ui';
import DateTimeText from '@/components/DateTimeText';
import { SessionClientIcon } from '@/components/SessionClientTag';
import { confirmDanger } from '@/utils/confirm';
import { SESSION_CLIENT_KIND_LABELS, type UserSession } from '@zenith/shared/identity';
import { formatSessionPolicyHint, type SessionConcurrencyPolicy } from '@zenith/shared/settings';

const { Text } = Typography;

/** 会话并发策略生效时向用户说明：为什么会被挤下线 / 为什么新设备登不上 */
export function SessionPolicyHint({ policy }: { readonly policy: SessionConcurrencyPolicy | undefined }) {
  if (!policy || policy.maxSessions <= 0) return null;
  return (
    <Banner
      type="info"
      closeIcon={null}
      fullMode={false}
      style={{ marginBottom: 12 }}
      description={`当前策略：${formatSessionPolicyHint(policy)}`}
    />
  );
}

export function SessionList({
  sessions,
  loading,
  onKick,
}: {
  readonly sessions: UserSession[];
  readonly loading?: boolean;
  readonly onKick: (tokenId: string) => void;
}) {
  return (
    <SemiList
      className="session-list"
      dataSource={sessions}
      emptyContent={<div className="session-list-empty">暂无在线设备信息</div>}
      loading={loading}
      renderItem={(session: UserSession) => (
        <SemiList.Item
          key={session.tokenId}
          align="center"
          className="session-list-item"
          main={
            <div className="session-list-main">
              <SessionClientIcon client={session.client} size={16} className="session-list-client" />
              <Text strong>{session.browser}</Text>
              <Text type="tertiary" size="small">
                {SESSION_CLIENT_KIND_LABELS[session.client] ?? session.client}
              </Text>
              {session.isCurrent && (
                <Tag color="blue" size="small">
                  当前设备
                </Tag>
              )}
              <Text type="tertiary" size="small" className="session-list-meta">
                {session.os} · {session.location ? `${session.location}（${session.ip}）` : `IP: ${session.ip}`}
                {' · '}登录 <DateTimeText value={session.loginAt} />
                {' · '}活跃 <DateTimeText value={session.lastActiveAt} />
              </Text>
            </div>
          }
          extra={
            !session.isCurrent && (
              <Button
                theme="borderless"
                type="danger"
                size="small"
                onClick={() => {
                  confirmDanger({
                    title: '确定要退出该设备吗？',
                    onOk: () => onKick(session.tokenId),
                  });
                }}
              >
                退出
              </Button>
            )
          }
        />
      )}
    />
  );
}
