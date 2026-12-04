import { FormPasswordInput } from '@/components/PasswordInput';
import { useState } from 'react';
import { Form, Button, Typography, Toast, Tag, Space, Spin, Avatar, Modal, Tabs, List as SemiList, Descriptions, Divider, PinCode, Banner, useFormState } from '@douyinfe/semi-ui';
import { UserRound, Shield, Monitor, List, Key, LogOut, Plus, Copy, CheckCircle, Smartphone, ShieldCheck, BellRing, PenTool } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';

import { OAUTH_PROVIDERS, OAUTH_PROVIDER_LABELS, SESSION_CLIENT_KIND_LABELS } from '@zenith/shared/identity';
import type { User as UserType, OAuthProviderType, UserSession, UserApiTokenCreated, MfaFactor, TotpSetupResult } from '@zenith/shared/identity';
import { AppModal } from '@/components/AppModal';
import { AvatarSelectModal } from '@/components/AvatarSelectModal';
import { uploadAvatarBlobToFileCenter } from '@/utils/avatar-upload';
import { UserAvatar } from '@/components/UserAvatar';
import { OAuthProviderIcon } from '@/components/OAuthProviderIcon';
import { SessionClientIcon } from '@/components/SessionClientTag';
import { formatDateForApi, formatDateTime, formatDateTimeForApi } from '@/utils/date';
import DateTimeText from '@/components/DateTimeText';
import type { PasswordRules as PasswordPolicy, SessionConcurrencyPolicy } from '@zenith/shared/settings';
import { formatSessionPolicyHint } from '@zenith/shared/settings';
import { useMySettings } from '@/hooks/queries/settings-projections';
import { PasswordStrengthMeter } from '@/components/PasswordStrengthMeter';
import ConfigurableTable from '@/components/ConfigurableTable';
import { useDictItems } from '@/hooks/useDictItems';
import { usePagination } from '@/hooks/usePagination';
import DictTag from '@/components/DictTag';
import { confirmAndDelete, listTableProps } from '@/components/list-page';
import { confirmDanger } from '@/utils/confirm';
import { copyText } from '@/utils/clipboard';
import {
  useBeginTotpSetup,
  useChangeProfilePassword,
  useCreateApiToken,
  useDeleteApiToken,
  useDisableMfaFactor,
  useDeleteMfaFactor,
  useKickOtherProfileSessions,
  useKickProfileSession,
  useProfileApiTokens,
  useProfileMfaFactors,
  useProfileOauthAccounts,
  useProfileOAuthBindUrl,
  useProfileSessions,
  useUnbindProfileOAuth,
  useUpdateProfile,
  useVerifyTotpSetup,
} from '@/hooks/queries/profile';
import { useMyOAuth2Grants, useRevokeMyOAuth2Grant } from '@/hooks/queries/oauth2-apps';
import { useOAuthProviders } from '@/hooks/queries/auth-public';
import type { OAuth2MyGrant } from '@zenith/shared/open-platform';
import './ProfilePage.css';
import { createdAtColumn, dateTimeColumn, overflowTagColumn } from '../../utils/table-columns';
import { abortSubmit } from '@/lib/abort-submit';
import { rememberOAuthPending } from '@/lib/oauth-pending';

import { useEditModal } from '@/hooks/useEditModal';
import { useAuth } from '@/hooks/useAuth';
import { LOCK_SCREEN_STORAGE_KEYS } from '@/hooks/useLockScreen';
import { useOptionalPreferences } from '@/hooks/usePreferences';
import { useUrlTabState } from '@/hooks/useUrlTabState';
import { UserLoginLogsPanel, UserOperationLogsPanel } from '@/components/logs/UserLogsPanels';
import MySignatureTab from './MySignatureTab';
import NotificationSettingsTab from './NotificationSettingsTab';
import { EditFormModal } from '@/components/EditFormModal';
const { Title, Text } = Typography;

/** 跟随主题色的浅底标签：Semi Tag 的 color 只支持固定色板，主题色走 CSS 变量覆盖（亮 / 暗主题与主题色切换自动跟随） */
const THEME_TAG_STYLE = {
  color: 'var(--semi-color-primary)',
  backgroundColor: 'var(--semi-color-primary-light-default)',
  borderColor: 'transparent',
} as const;

type SectionKey = 'profile' | 'signature' | 'security' | 'notifications' | 'devices' | 'login' | 'operation' | 'api-tokens' | 'authorized-apps';

/** 个人视角的记录面板 scope：模块级常量，避免每次渲染换引用 */
const SELF_LOGS_SCOPE = { kind: 'self' } as const;

type TokenExpiresPreset = '7d' | '30d' | '90d' | '180d' | '365d' | 'never' | 'custom';

interface TokenFormValues {
  name: string;
  expiresPreset: TokenExpiresPreset;
  expiresAt?: Date | string | null;
}

const TOKEN_EXPIRES_PRESET_DAYS: Partial<Record<TokenExpiresPreset, number>> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
  '180d': 180,
  '365d': 365,
};

const TOKEN_EXPIRES_PRESET_OPTIONS: Array<{ value: TokenExpiresPreset; label: string }> = [
  { value: '7d', label: '7 天' },
  { value: '30d', label: '30 天' },
  { value: '90d', label: '90 天' },
  { value: '180d', label: '180 天' },
  { value: '365d', label: '1 年' },
  { value: 'never', label: '永不过期' },
  { value: 'custom', label: '自定义' },
];

const FULL_WIDTH_STYLE = { width: '100%' } as const;
const TOKEN_NAME_RULES = [{ required: true, message: '请填写 Token 名称' }];
const TOKEN_EXPIRES_AT_RULES = [{ required: true, message: '请选择过期时间' }];

function computeTokenExpiresAt(preset: TokenExpiresPreset, now = new Date()): Date | null {
  const days = TOKEN_EXPIRES_PRESET_DAYS[preset];
  if (!days) return null;
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
}

function isBeforeToday(date?: Date): boolean {
  if (!date) return false;
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  return date < startOfToday;
}

function TokenExpiresFields({ openedAt }: Readonly<{ openedAt: Date }>) {
  const { values } = useFormState<TokenFormValues>();
  const preset: TokenExpiresPreset = values?.expiresPreset ?? '30d';
  const presetExpiresAt = computeTokenExpiresAt(preset, openedAt);
  const presetHint = presetExpiresAt
    ? `将于 ${formatDateTime(presetExpiresAt)} 过期`
    : preset === 'never'
      ? '永久有效，请妥善保管并定期轮换'
      : undefined;

  return (
    <>
      <Form.Select
        field="expiresPreset"
        label="有效期"
        initValue="30d"
        optionList={TOKEN_EXPIRES_PRESET_OPTIONS}
        extraText={presetHint}
        style={FULL_WIDTH_STYLE}
      />
      {preset === 'custom' && (
        <Form.DatePicker
          field="expiresAt"
          label="过期时间"
          type="dateTime"
          position="right"
          placeholder="请选择过期时间"
          rules={TOKEN_EXPIRES_AT_RULES}
          style={FULL_WIDTH_STYLE}
          disabledDate={isBeforeToday}
        />
      )}
    </>
  );
}

interface ProfilePageProps {
  readonly user: Omit<UserType, 'password'>;
  readonly onLogout?: () => void;
}

/** 会话并发策略生效时向用户说明：为什么会被挤下线 / 为什么新设备登不上 */
function SessionPolicyHint({ policy }: { readonly policy: SessionConcurrencyPolicy | undefined }) {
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

function SessionList({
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
          main={(
            <div className="session-list-main">
              <SessionClientIcon client={session.client} size={16} className="session-list-client" />
              <Text strong>{session.browser}</Text>
              <Text type="tertiary" size="small">{SESSION_CLIENT_KIND_LABELS[session.client] ?? session.client}</Text>
              {session.isCurrent && <Tag color="blue" size="small">当前设备</Tag>}
              <Text type="tertiary" size="small" className="session-list-meta">
                {session.os} · {session.location ? `${session.location}（${session.ip}）` : `IP: ${session.ip}`}
                {' · '}登录 <DateTimeText value={session.loginAt} />
                {' · '}活跃 <DateTimeText value={session.lastActiveAt} />
              </Text>
            </div>
          )}
          extra={!session.isCurrent && (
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
          )}
        />
      )}
    />
  );
}

export default function ProfilePage({ user, onLogout }: ProfilePageProps) {
  const [activeSection, setActiveSection] = useUrlTabState(['profile', 'signature', 'security', 'notifications', 'devices', 'login', 'operation', 'api-tokens', 'authorized-apps'] as const, 'profile');
  const { logout, parkedAccounts, impersonation, endImpersonation } = useAuth();
  const confirmLogout = useOptionalPreferences()?.preferences.confirmLogout ?? true;

  // ─── 基本信息 ────────────────────────────────────────────────────────────────
  const { options: genderOptions } = useDictItems('user_gender');

  // ─── 头像裁剪 ────────────────────────────────────────────────────────────────
  const [avatarSelectVisible, setAvatarSelectVisible] = useState(false);
  // ─── 账号安全 ────────────────────────────────────────────────────────────────
  const [changePwdVal, setChangePwdVal] = useState('');
  const [totpSetup, setTotpSetup] = useState<TotpSetupResult | null>(null);
  const [totpCode, setTotpCode] = useState('');

  // ─── 我的设备 ────────────────────────────────────────────────────────────────

  // ─── API Token ───────────────────────────────────────────────────────────────
  const [createdToken, setCreatedToken] = useState<UserApiTokenCreated | null>(null);
  const [tokenCopied, setTokenCopied] = useState(false);
  const [tokenOpenedAt, setTokenOpenedAt] = useState(() => new Date());

  // 密码规则来自运行时设置的登录用户投影（与布局共用一次请求）
  const mySettingsQuery = useMySettings();
  const oauthAccountsQuery = useProfileOauthAccounts(activeSection === 'security');
  const oauthProvidersQuery = useOAuthProviders(activeSection === 'security');
  const mfaFactorsQuery = useProfileMfaFactors(activeSection === 'security');
  const sessionsQuery = useProfileSessions(activeSection === 'devices');
  const apiTokensQuery = useProfileApiTokens(activeSection === 'api-tokens');

  // ─── 已授权应用 ──────────────────────────────────────────────────────────────
  const {
    page: myGrantsPage,
    pageSize: myGrantsPageSize,
    buildPagination: buildMyGrantsPagination,
  } = usePagination();
  const myGrantsQuery = useMyOAuth2Grants(
    myGrantsPage,
    myGrantsPageSize,
    activeSection === 'authorized-apps',
  );
  const revokeGrantMutation = useRevokeMyOAuth2Grant();

  async function handleRevokeGrant(id: number) {
    await revokeGrantMutation.mutateAsync({ params: { id } });
    Toast.success('已撤销该应用的授权');
  }

  const passwordPolicy: PasswordPolicy | null = mySettingsQuery.data?.identitySecurity.password ?? null;
  const oauthAccounts = oauthAccountsQuery.data ?? [];
  const enabledOAuthProviders = oauthProvidersQuery.data ?? [];
  // 可绑定的只有后台已启用的提供方；已绑定但后来被停用的仍列出，允许解绑
  const visibleOAuthProviders = OAUTH_PROVIDERS.filter(
    (provider) => enabledOAuthProviders.includes(provider) || oauthAccounts.some((a) => a.provider === provider),
  );
  const mfaFactors = mfaFactorsQuery.data ?? [];
  const sessions = sessionsQuery.data ?? [];

  const updateProfileMutation = useUpdateProfile();
  const updateAvatarMutation = useUpdateProfile();
  const changePasswordMutation = useChangeProfilePassword();
  const oauthBindUrlMutation = useProfileOAuthBindUrl();
  const oauthUnbindMutation = useUnbindProfileOAuth();
  const beginTotpSetupMutation = useBeginTotpSetup();
  const verifyTotpSetupMutation = useVerifyTotpSetup();
  const disableMfaMutation = useDisableMfaFactor();
  const deleteMfaMutation = useDeleteMfaFactor();
  const kickOthersMutation = useKickOtherProfileSessions();
  const kickSessionMutation = useKickProfileSession();
  const createTokenMutation = useCreateApiToken();
  const deleteTokenMutation = useDeleteApiToken();
  // 完整 token 只返回一次：创建成功后由结果框展示并复制，不再叠加默认成功提示
  const tokenModal = useEditModal<UserApiTokenCreated, TokenFormValues, { name: string; expiresAt?: string }>({
    save: {
      mutateAsync: ({ values }) => createTokenMutation.mutateAsync({ body: values }),
      isPending: createTokenMutation.isPending,
    },
    defaults: { expiresPreset: '30d' },
    beforeSave: (values) => {
      const name = values.name.trim();
      if (!name) {
        Toast.error('请填写 Token 名称');
        abortSubmit('validation');
      }
      const preset = values.expiresPreset ?? '30d';
      if (preset === 'never') return { name };
      if (preset === 'custom') {
        if (!values.expiresAt) {
          Toast.error('请选择过期时间');
          abortSubmit('validation');
        }
        const customDate = values.expiresAt instanceof Date ? values.expiresAt : new Date(values.expiresAt);
        if (Number.isNaN(customDate.getTime()) || customDate.getTime() <= Date.now()) {
          Toast.error('过期时间必须晚于当前时间');
          abortSubmit('validation');
        }
        return { name, expiresAt: formatDateTimeForApi(customDate) };
      }
      const expiresAt = computeTokenExpiresAt(preset);
      return expiresAt ? { name, expiresAt: formatDateTimeForApi(expiresAt) } : { name };
    },
    successMessage: () => null,
    onSaved: (created) => setCreatedToken(created),
  });

  const profileLoading = updateProfileMutation.isPending;
  const pwdLoading = changePasswordMutation.isPending;
  const oauthLoading = oauthAccountsQuery.isFetching || oauthProvidersQuery.isFetching;
  const mfaLoading = mfaFactorsQuery.isFetching;
  const sessionsLoading = sessionsQuery.isFetching;
  const kickOthersLoading = kickOthersMutation.isPending;
  const apiTokensLoading = apiTokensQuery.isFetching;
  const totpSubmitting = beginTotpSetupMutation.isPending || verifyTotpSetupMutation.isPending;
  const avatarLoading = updateAvatarMutation.isPending;

  // ─── 事件处理 ────────────────────────────────────────────────────────────────

  async function handleUpdateProfile(values: { nickname: string; email: string; phone?: string; gender?: string | null; birthDate?: Date | string | null }) {
    await updateProfileMutation.mutateAsync({ body: { ...values, gender: values.gender ?? null, birthDate: values.birthDate ? formatDateForApi(values.birthDate) : null } });
    Toast.success('资料已更新');
  }

  async function handleChangePassword(values: { oldPassword: string; newPassword: string; confirmPassword: string }) {
    if (values.newPassword !== values.confirmPassword) { Toast.error('两次密码输入不一致'); return; }
    await changePasswordMutation.mutateAsync({ body: { oldPassword: values.oldPassword, newPassword: values.newPassword } });
    Toast.success('密码修改成功，请重新登录');
    setChangePwdVal('');
  }

  async function handleOAuthBind(provider: OAuthProviderType) {
    const res = await oauthBindUrlMutation.mutateAsync({ params: { provider } });
    if (res.authUrl) {
      // 绑定意图 + state 暂存：回调页据此走 `oauthContract.bind`，保持当前会话不被替换
      rememberOAuthPending({ state: res.state, provider, intent: 'bind' });
      globalThis.location.href = res.authUrl;
    }
  }

  async function handleOAuthUnbind(provider: OAuthProviderType) {
    await oauthUnbindMutation.mutateAsync({ params: { provider } });
    Toast.success('已解绑');
  }

  async function handleBeginTotpSetup() {
    const res = await beginTotpSetupMutation.mutateAsync({});
    setTotpSetup(res);
    setTotpCode('');
  }

  async function handleVerifyTotpSetup() {
    if (!totpSetup) return;
    await verifyTotpSetupMutation.mutateAsync({ body: { factorId: totpSetup.factorId, code: totpCode } });
    Toast.success('TOTP 已绑定');
    setTotpSetup(null);
    setTotpCode('');
  }

  async function handleDisableMfaFactor(id: number) {
    await disableMfaMutation.mutateAsync({ params: { id } });
    Toast.success('已停用');
  }

  async function handleDeleteMfaFactor(id: number) {
    await deleteMfaMutation.mutateAsync({ params: { id } });
    Toast.success('已删除');
  }

  async function handleKickOthers() {
    await kickOthersMutation.mutateAsync({});
    Toast.success('操作成功');
  }

  async function handleKickSession(tokenId: string) {
    await kickSessionMutation.mutateAsync({ params: { tokenId } });
    Toast.success('已退出该设备');
  }

  async function handleDeleteToken(id: number) {
    await deleteTokenMutation.mutateAsync({ params: { id } });
    Toast.success('Token 已撤销');
  }

  function copyToken(token: string) {
    void copyText(token).then((ok) => {
      if (!ok) { Toast.error('复制失败，请手动复制'); return; }
      setTokenCopied(true);
      setTimeout(() => setTokenCopied(false), 2000);
    });
  }

  async function handleRemoveAvatar() {
    confirmAndDelete({
      title: '确定要移除头像吗？',
      content: '移除后将使用昵称缩写作为默认头像。',
      run: () => updateAvatarMutation.mutateAsync({ body: { avatar: null } }),
      successMessage: '头像已移除',
    });
  }

  function openAvatarPicker() {
    setAvatarSelectVisible(true);
  }

  async function handleApplyPreset(url: string) {
    setAvatarSelectVisible(false);
    await updateAvatarMutation.mutateAsync({ body: { avatar: url } });
    Toast.success('头像已更新');
  }

  function handleLogoutClick() {
    if (impersonation) {
      for (const key of LOCK_SCREEN_STORAGE_KEYS) localStorage.removeItem(key);
      void endImpersonation();
      return;
    }
    const doLogout = () => { (onLogout ?? logout)(); };
    if (!confirmLogout) {
      doLogout();
      return;
    }
    const nextAccount = parkedAccounts[0];
    confirmDanger({
      title: '确认退出',
      content: nextAccount
        ? `确定要退出当前账号吗？退出后将切换到「${nextAccount.nickname || nextAccount.username}」。`
        : '确定要退出登录吗？',
      okText: '退出',
      cancelText: '取消',
      onOk: doLogout,
    });
  }

  // ─── 静态配置 ────────────────────────────────────────────────────────────────

  return (
    <div className="page-container page-tabs-page">
      <div className="profile-content-card">
        <Tabs
          collapsible="auto"
          activeKey={activeSection}
          onChange={(v) => setActiveSection(v as SectionKey)}
          className="profile-tabs"
        >
            {/* ── 基本信息 ──────────────────────────────────────── */}
            <Tabs.TabPane
              itemKey="profile"
              tab={<span className="profile-tab-label"><UserRound size={14} /><span>基本信息</span></span>}
            >
              <div className="profile-section">
                  <div className="profile-section-header">
                    <div className="section-title" style={{ margin: 0 }}>基本信息</div>
                    <Button
                      type="danger"
                      theme="light"
                      size="small"
                      icon={<LogOut size={14} />}
                      onClick={handleLogoutClick}
                    >
                      {impersonation ? `结束模拟并返回 ${impersonation.operatorUsername}` : '退出登录'}
                    </Button>
                  </div>
                    <div className="profile-basic-overview">
                      <div className="avatar-column">
                        <button
                          type="button"
                          className="avatar-upload-trigger"
                          onClick={openAvatarPicker}
                          aria-label="更换头像"
                        >
                          {avatarLoading ? (
                            <div className="avatar-loading-wrapper" style={{ width: 80, height: 80 }}><Spin /></div>
                          ) : (
                            <>
                              <UserAvatar
                                name={user.nickname || '用户'}
                                avatar={user.avatar}
                                semiSize="extra-large"
                                size={80}
                                style={{ fontSize: 28 }}
                              />
                              <div className="avatar-upload-mask">更换头像</div>
                            </>
                          )}
                        </button>
                        <Button size="small" theme="light" loading={avatarLoading} onClick={openAvatarPicker} style={{ width: '100%' }}>更换头像</Button>
                      </div>
                      <div className="profile-basic-summary">
                        <div className="profile-basic-heading">
                          <Title heading={5} style={{ margin: 0 }}>{user.nickname}</Title>
                          <Text type="tertiary" size="small">@{user.username}</Text>
                        </div>
                        <Descriptions
                          align="plain"
                          layout="horizontal"
                          column={2}
                          style={{ width: '100%' }}
                          data={[
                            { key: '手机号', value: user.phone, hidden: !user.phone },
                            { key: '邮箱', value: user.email },
                            {
                              key: '性别',
                              value: <DictTag dictCode="user_gender" value={user.gender} />,
                              hidden: !user.gender,
                            },
                            { key: '出生日期', value: user.birthDate, hidden: !user.birthDate },
                            { key: '部门', value: user.departmentName, hidden: !user.departmentName },
                            {
                              key: '岗位',
                              value: user.positions?.length ? (
                                <Space spacing={4} style={{ display: 'inline-flex', flexWrap: 'wrap' }}>
                                  {user.positions.map((p) => <Tag key={p.id} size="small" style={THEME_TAG_STYLE}>{p.name}</Tag>)}
                                </Space>
                              ) : undefined,
                              hidden: !user.positions?.length,
                            },
                            {
                              key: '角色',
                              value: user.roles?.length ? (
                                <Space spacing={4} style={{ display: 'inline-flex', flexWrap: 'wrap' }}>
                                  {user.roles.map((r) => <Tag key={r.id} size="small" style={THEME_TAG_STYLE}>{r.name}</Tag>)}
                                </Space>
                              ) : '无角色',
                            },
                            { key: '注册时间', value: formatDateTime(user.createdAt) },
                          ]}
                        />
                      </div>
                    </div>

                    <Divider margin={28} />

                    <div className="section-title">资料编辑</div>
                  <Form
                    initValues={{ nickname: user.nickname, email: user.email ?? '', phone: user.phone ?? '', gender: user.gender ?? undefined, birthDate: user.birthDate ?? undefined }}
                    onSubmit={handleUpdateProfile}
                    allowEmpty
                    labelPosition="left"
                    labelWidth={80}
                  >
                    <Form.Input
                      field="nickname"
                      label="昵称"
                      placeholder="请输入昵称"
                      rules={[{ required: true, message: '昵称不能为空' }]}
                      style={{ width: 320 }}
                    />
                    <Form.Input
                      field="phone"
                      label="手机号"
                      placeholder="请输入手机号（选填）"
                      rules={[
                        { pattern: /^1[3-9]\d{9}$/, message: '请输入正确的手机号码' },
                      ]}
                      style={{ width: 320 }}
                    />
                    <Form.Input
                      field="email"
                      label="邮箱"
                      placeholder="请输入邮箱（选填）"
                      rules={[{ type: 'email', message: '邮箱格式不正确' }]}
                      style={{ width: 320 }}
                    />
                    <Form.Select
                      field="gender"
                      label="性别"
                      style={{ width: 320 }}
                      showClear
                      optionList={genderOptions}
                      placeholder="请选择性别（选填）"
                    />
                    <Form.DatePicker
                      field="birthDate"
                      label="出生日期"
                      type="date"
                      style={{ width: 320 }}
                      placeholder="请选择出生日期（选填）"
                      showClear
                    />
                    <Form.Slot>
                      <Button htmlType="submit" type="primary" loading={profileLoading}>保存修改</Button>
                    </Form.Slot>
                  </Form>
              </div>
            </Tabs.TabPane>

            {/* ── 账号安全 ──────────────────────────────────────── */}
            <Tabs.TabPane
              itemKey="security"
              tab={<span className="profile-tab-label"><Shield size={14} /><span>账号安全</span></span>}
            >
              <div className="profile-section">
                  <div className="section-title">修改密码</div>
                  <Form onSubmit={handleChangePassword} labelPosition="left" labelWidth={100}>
                    <FormPasswordInput
                      field="oldPassword"
                      label="原密码"
                      placeholder="请输入原密码"
                      rules={[{ required: true, message: '请输入原密码' }]}
                      style={{ width: 320 }}
                    />
                    <FormPasswordInput
                      field="newPassword"
                      label="新密码"
                      placeholder="请输入新密码"
                      rules={[
                        { required: true, message: '请输入新密码' },
                        ...(passwordPolicy?.minLength ? [{ min: passwordPolicy.minLength, message: `密码至少${passwordPolicy.minLength}个字符` }] : []),
                      ]}
                      style={{ width: 320 }}
                      onChange={(v) => setChangePwdVal(String(v ?? ''))}
                      helpText={<PasswordStrengthMeter password={changePwdVal} policy={passwordPolicy} />}
                    />
                    <FormPasswordInput
                      field="confirmPassword"
                      label="确认密码"
                      placeholder="请再次输入新密码"
                      rules={[{ required: true, message: '请确认新密码' }]}
                      style={{ width: 320 }}
                    />
                    <Form.Slot>
                      <Button htmlType="submit" type="primary" loading={pwdLoading}>修改密码</Button>
                    </Form.Slot>
                  </Form>

                  <Divider margin={28} />

                  <div className="section-title">多因素认证</div>
                  <SemiList
                    className="mfa-list"
                    dataSource={mfaFactors}
                    loading={mfaLoading}
                    emptyContent={<div style={{ padding: 24, textAlign: 'center', color: 'var(--semi-color-text-2)' }}>暂未绑定 MFA 因子</div>}
                    renderItem={(factor: MfaFactor) => (
                      <SemiList.Item
                        key={factor.id}
                        align="center"
                        className="oauth-list-item"
                        header={<span className="oauth-list-icon"><Smartphone size={16} /></span>}
                        main={(
                          <div className="oauth-list-main">
                            <Text strong>{factor.name}</Text>
                            {/* eslint-disable-next-line no-restricted-syntax -- 三态：已启用 / 待验证 / 已停用 */}
                            <Tag color={factor.status === 'enabled' ? 'green' : 'grey'} size="small">
                              {factor.status === 'enabled' ? '已启用' : factor.status === 'pending' ? '待验证' : '已停用'}
                            </Tag>
                            {factor.lastUsedAt && <Text type="tertiary" size="small">上次使用 <DateTimeText value={factor.lastUsedAt} /></Text>}
                          </div>
                        )}
                        extra={factor.status === 'enabled' ? (
                          <Button
                            theme="borderless"
                            type="danger"
                            size="small"
                            onClick={() => {
                              confirmDanger({
                                title: '确定要停用该 MFA 因子吗？',
                                onOk: () => handleDisableMfaFactor(factor.id),
                              });
                            }}
                          >
                            停用
                          </Button>
                        ) : (
                          <Button
                            theme="borderless"
                            type="danger"
                            size="small"
                            onClick={() => {
                              confirmDanger({
                                title: '确定要删除该 MFA 因子吗？',
                                content: '删除后不可恢复，如需继续使用请重新绑定。',
                                onOk: () => handleDeleteMfaFactor(factor.id),
                              });
                            }}
                          >
                            删除
                          </Button>
                        )}
                      />
                    )}
                  />
                  <Button
                    type="primary"
                    theme="light"
                    size="small"
                    icon={<Plus size={14} />}
                    loading={totpSubmitting}
                    style={{ marginTop: 12 }}
                    onClick={handleBeginTotpSetup}
                  >
                    绑定身份验证器
                  </Button>

                  <Divider margin={28} />

                  <div className="section-title">第三方账号绑定</div>
                  {!oauthLoading && visibleOAuthProviders.length === 0 ? (
                    <Text type="tertiary">管理员尚未启用任何第三方登录方式</Text>
                  ) : (
                  <SemiList
                    bordered
                    className="oauth-list"
                    dataSource={visibleOAuthProviders}
                    loading={oauthLoading}
                    renderItem={(provider: OAuthProviderType) => {
                        const label = OAUTH_PROVIDER_LABELS[provider];
                        const bound = oauthAccounts.find((a) => a.provider === provider);
                        return (
                          <SemiList.Item
                            key={provider}
                            align="center"
                            className="oauth-list-item"
                            header={(
                              <span className="oauth-list-icon">
                                <OAuthProviderIcon provider={provider} />
                              </span>
                            )}
                            main={(
                              <div className="oauth-list-main">
                                <Text strong>{label}</Text>
                                {bound ? (
                                  <Tag color="green" size="small">已绑定 · {bound.nickname || bound.openId}</Tag>
                                ) : (
                                  <Tag color="grey" size="small">未绑定</Tag>
                                )}
                              </div>
                            )}
                            extra={bound ? (
                              <Button theme="borderless" type="danger" size="small" onClick={() => {
                                confirmDanger({
                                  title: `确定要解绑 ${label} 账号吗？`,
                                  onOk: () => handleOAuthUnbind(provider),
                                });
                              }}>解绑</Button>
                            ) : (
                              <Button theme="borderless" size="small" onClick={() => handleOAuthBind(provider)}>绑定</Button>
                            )}
                          />
                        );
                    }}
                  />
                  )}
              </div>
            </Tabs.TabPane>

            <Tabs.TabPane itemKey="signature" tab={<span className="profile-tab-label"><PenTool size={14} /><span>我的签名</span></span>}>
              {activeSection === 'signature' && <MySignatureTab />}
            </Tabs.TabPane>

            {/* ── 通知设置 ──────────────────────────────────────── */}
            <Tabs.TabPane
              itemKey="notifications"
              tab={<span className="profile-tab-label"><BellRing size={14} /><span>通知设置</span></span>}
            >
              {activeSection === 'notifications' && <NotificationSettingsTab />}
            </Tabs.TabPane>

            {/* ── 我的设备 ──────────────────────────────────────── */}
            <Tabs.TabPane
              itemKey="devices"
              tab={<span className="profile-tab-label"><Monitor size={14} /><span>我的设备</span></span>}
            >
              <div className="profile-section">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
                    <div className="section-title" style={{ margin: 0 }}>在线设备</div>
                    <Button type="danger" theme="light" size="small" loading={kickOthersLoading} icon={<LogOut size={14} />} onClick={() => {
                      confirmDanger({
                        title: '确定要退出其他所有设备吗？',
                        content: '退出后其他设备将需要重新登录。',
                        onOk: handleKickOthers,
                      });
                    }}>
                      退出其他设备
                    </Button>
                  </div>
                  <SessionPolicyHint policy={mySettingsQuery.data?.identitySecurity.session} />
                  <SessionList sessions={sessions} loading={sessionsLoading} onKick={handleKickSession} />
              </div>
            </Tabs.TabPane>

            {/* ── 登录记录 ──────────────────────────────────────── */}
            <Tabs.TabPane
              itemKey="login"
              tab={<span className="profile-tab-label"><List size={14} /><span>登录记录</span></span>}
            >
              <div className="profile-section">
                <UserLoginLogsPanel
                  scope={SELF_LOGS_SCOPE}
                  enabled={activeSection === 'login'}
                  columnSettingsKey="profile-login-logs"
                />
              </div>
            </Tabs.TabPane>

            {/* ── 操作记录 ──────────────────────────────────────── */}
            <Tabs.TabPane
              itemKey="operation"
              tab={<span className="profile-tab-label"><List size={14} /><span>操作记录</span></span>}
            >
              <div className="profile-section">
                <UserOperationLogsPanel
                  scope={SELF_LOGS_SCOPE}
                  enabled={activeSection === 'operation'}
                  columnSettingsKey="profile-operation-logs"
                />
              </div>
            </Tabs.TabPane>

            {/* ── API Token ─────────────────────────────────────── */}
            <Tabs.TabPane
              itemKey="api-tokens"
              tab={<span className="profile-tab-label"><Key size={14} /><span>API Token</span></span>}
            >
              <div className="profile-section">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <div className="section-title" style={{ margin: 0 }}>API Token</div>
                    <Button
                      type="primary"
                      size="small"
                      icon={<Plus size={14} />}
                      onClick={() => { setTokenOpenedAt(new Date()); tokenModal.openCreate(); }}
                    >
                      新建 Token
                    </Button>
                  </div>
                  <Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 16 }}>
                    Token 可通过 <code>Authorization: Bearer YOUR_TOKEN</code> 头访问 API，每人最多 20 个。
                  </Text>
                  {apiTokensLoading ? (
                    <div style={{ textAlign: 'center', padding: 40 }}><Spin /></div>
                  ) : (
                    <ConfigurableTable
                      {...listTableProps(apiTokensQuery)}
                      columns={[
                        { title: '名称', dataIndex: 'name', minWidth: 150, render: (v: string) => <Text strong>{v}</Text> },
                        { title: 'Token 前缀', dataIndex: 'tokenPrefix', width: 160, render: (v: string) => <code style={{ fontSize: 12 }}>{v}</code> },
                        dateTimeColumn('最后使用', 'lastUsedAt', { empty: '未使用' }),
                        dateTimeColumn('过期时间', 'expiresAt', { empty: '永久有效' }),
                        createdAtColumn,
                        {
                          title: '操作', dataIndex: 'id', width: 80, fixed: 'right',
                          render: (id: number) => (
                            <Button theme="borderless" type="danger" size="small" onClick={() => {
                              confirmDanger({
                                title: '确定要撤销该 Token 吗？',
                                content: '撤销后将无法恢复，使用该 Token 的调用将立即失效。',
                                onOk: () => handleDeleteToken(id),
                              });
                            }}>撤销</Button>
                          ),
                        },
                      ]}
                    />
                  )}
              </div>
            </Tabs.TabPane>

            {/* ── 已授权应用 ────────────────────────────────────── */}
            <Tabs.TabPane
              itemKey="authorized-apps"
              tab={<span className="profile-tab-label"><ShieldCheck size={14} /><span>已授权应用</span></span>}
            >
              <div className="profile-section">
                <div className="section-title" style={{ marginTop: 0 }}>已授权的第三方应用</div>
                <Text type="tertiary" size="small" style={{ display: 'block', marginBottom: 16 }}>
                  这些应用已获得你的授权，可按下列权限范围访问你的账户信息。撤销后，该应用已签发的令牌会立即失效。
                </Text>
                <ConfigurableTable
                  columnSettingsKey="profile-authorized-apps"
                  {...listTableProps(myGrantsQuery, { pagination: buildMyGrantsPagination })}
                  columns={[
                    {
                      title: '应用',
                      dataIndex: 'appName',
                      width: 200,
                      render: (v: string, record: OAuth2MyGrant) => (
                        <Space spacing={8}>
                          {record.appLogoUrl
                            ? <Avatar src={record.appLogoUrl} size="extra-small" shape="square" />
                            : <Avatar size="extra-small" shape="square" color="blue">{v.slice(0, 1)}</Avatar>}
                          <Text strong>{v}</Text>
                        </Space>
                      ),
                    },
                    {
                      title: '环境',
                      dataIndex: 'environment',
                      width: 100,
                      render: (v: OAuth2MyGrant['environment']) => (
                        <Tag size="small" color={v === 'production' ? 'green' : 'grey'}>
                          {v === 'production' ? '生产环境' : '沙箱环境'}
                        </Tag>
                      ),
                    },
                    overflowTagColumn<OAuth2MyGrant>({
                      title: '授权范围',
                      dataIndex: 'scopes',
                      minWidth: 200,
                      contentWidth: '100%',
                      getItems: (v) => ((v as string[] | undefined) ?? []).map((s) => ({ key: s, label: s })),
                      tagColor: 'blue',
                      tagSize: 'small',
                      popoverWidth: 240,
                    }),
                    dateTimeColumn('首次授权', 'createdAt'),
                    dateTimeColumn('最近更新', 'updatedAt'),
                    {
                      title: '操作', dataIndex: 'id', width: 90, fixed: 'right',
                      render: (id: number, record: OAuth2MyGrant) => (
                        <Button theme="borderless" type="danger" size="small" onClick={() => {
                          confirmDanger({
                            title: `撤销对「${record.appName}」的授权？`,
                            content: '撤销后该应用将无法再访问你的账户信息，已签发的访问令牌立即失效。',
                            onOk: () => handleRevokeGrant(id),
                          });
                        }}>撤销授权</Button>
                      ),
                    },
                  ]}
                />
              </div>
            </Tabs.TabPane>

          </Tabs>
      </div>

      {/* ── 头像选择 Modal（预设 + 本地上传裁剪 + 移除） ─────────────────────────────── */}
      <AvatarSelectModal
        visible={avatarSelectVisible}
        currentAvatar={user.avatar}
        confirmLoading={updateAvatarMutation.isPending}
        uploadBlob={uploadAvatarBlobToFileCenter}
        onCancel={() => setAvatarSelectVisible(false)}
        onSelect={(url) => void handleApplyPreset(url)}
        onRemove={user.avatar ? handleRemoveAvatar : undefined}
      />

      <AppModal
        title="绑定身份验证器"
        visible={!!totpSetup}
        onCancel={() => { setTotpSetup(null); setTotpCode(''); }}
        footer={
          <Space>
            <Button onClick={() => { setTotpSetup(null); setTotpCode(''); }}>取消</Button>
            <Button type="primary" loading={totpSubmitting} onClick={handleVerifyTotpSetup}>确认绑定</Button>
          </Space>
        }
        width={480}
        centered
      >
        {totpSetup && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
            <QRCodeSVG value={totpSetup.otpauthUrl} size={180} />
            <Text type="tertiary" size="small" style={{ textAlign: 'center' }}>
              使用身份验证器扫描二维码，或手动输入密钥 <code>{totpSetup.secret}</code>。
            </Text>
            <PinCode
              count={6}
              value={totpCode}
              onChange={setTotpCode}
            />
          </div>
        )}
      </AppModal>

      {/* ── 新建 Token Modal ──────────────────────────────────────────────────────────────── */}
      <EditFormModal modal={tokenModal} title="新建 API Token" okText="创建" cancelText="取消" width={480} centered>
        <Form.Input
          field="name"
          label="名称"
          placeholder="如：本地开发、CI/CD 环境"
          rules={TOKEN_NAME_RULES}
          style={FULL_WIDTH_STYLE}
        />
        <TokenExpiresFields openedAt={tokenOpenedAt} />
      </EditFormModal>

      {/* ── 创建成功展示完整 Token ──────────────────────────────────────────── */}
      <Modal
        title="Token 创建成功"
        visible={!!createdToken}
        closeOnEsc
        onCancel={() => setCreatedToken(null)}
        footer={<Button type="primary" onClick={() => setCreatedToken(null)}>关闭</Button>}
        width={520}
        centered
      >
        <Text
          type="warning"
          style={{ display: 'block', marginBottom: 12, padding: '8px 12px', background: 'var(--semi-color-warning-light-default)', borderRadius: 'var(--semi-border-radius-medium)' }}
        >
          ⚠️ 请立即复制并安全保存此 Token，关闭后将无法再次查看完整内容。
        </Text>
        {createdToken && (
          <div className="token-display">
            <code style={{ flex: 1, wordBreak: 'break-all', fontSize: 12, lineHeight: 1.6 }}>{createdToken.token}</code>
            <Button
              icon={tokenCopied ? <CheckCircle size={14} /> : <Copy size={14} />}
              type={tokenCopied ? 'tertiary' : 'primary'}
              onClick={() => copyToken(createdToken.token)}
              style={{ flexShrink: 0 }}
            >
              {tokenCopied ? '已复制' : '复制'}
            </Button>
          </div>
        )}
      </Modal>
    </div>
  );
}
