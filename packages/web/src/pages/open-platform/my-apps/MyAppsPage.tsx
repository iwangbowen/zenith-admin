import { oauth2ClientSortFields } from '@zenith/shared/open-platform';
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Banner, Button, Checkbox, Col, Form, Modal, Row, SideSheet, Toast, Typography } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { Activity } from 'lucide-react';
import { enumValueOf } from '@zenith/shared/core';
import { isSafeOAuthRedirectUri } from '@zenith/shared/identity';
import {
  OAUTH2_GRANT_TYPE_LABELS,
  OAUTH2_GRANT_TYPES,
  OPEN_APP_ENVIRONMENT_OPTIONS,
  developerAppContract,
} from '@zenith/shared/open-platform';
import type { OAuth2Client, OAuth2GrantType } from '@zenith/shared/open-platform';
import ConfigurableTable from '@/components/ConfigurableTable';
import PageLoading from '@/components/PageLoading';
import { useOAuth2ApiScopes } from '@/hooks/queries/oauth2-apps';
import {
  useDeleteMyApp,
  useMyAppDetail,
  useMyAppList,
  useMyAppQuota,
  useRotateMyAppSecret,
  useSaveMyApp,
  useSubmitMyApp,
} from '@/hooks/queries/developer-apps';
import { CreateButton } from '@/components/toolbar-controls';
import { ListSearchToolbar, useCrudOperationColumn } from '@/components/list-page';
import { useEditModal } from '@/hooks/useEditModal';
import { MetricMeter, type MetricMeterTone } from '@/components/data-viz/MetricMeter';
import {
  useServerTableSort,
  copyableNoColumn,
  dateTimeColumn,
  renderEllipsis,
  renderEnabledStatusTag,
} from '@/utils/table-columns';
import { openAppEnvironmentColumn, openAppReviewStatusColumn, openAppScopesColumn } from '../open-app-columns';
import { useListPage } from '@/hooks/useListPage';
import { EditFormSheet } from '@/components/EditFormModal';
import { abortSubmit } from '@/lib/abort-submit';

const { Paragraph, Text } = Typography;

/** IP / CIDR 前端格式预检（与服务端 validateIpAllowlist 同口径的轻量版，服务端仍为最终校验） */
function isValidIpOrCidr(value: string): boolean {
  const [address, prefix, ...extra] = value.split('/');
  if (extra.length > 0) return false;
  const isV4 =
    address.split('.').length === 4 &&
    address.split('.').every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
  const isV6 = !isV4 && /^[0-9a-fA-F:]+$/.test(address) && address.includes(':');
  if (!isV4 && !isV6) return false;
  if (prefix === undefined) return true;
  return /^\d+$/.test(prefix) && Number(prefix) <= (isV4 ? 32 : 128);
}

interface FormValues {
  name: string;
  description?: string;
  logoUrl?: string;
  redirectUris: string[];
  allowedScopes: string[];
  grantTypes: OAuth2GrantType[];
  isPublic: boolean;
  signEnabled: boolean;
  ipAllowlist: string[];
  environment: OAuth2Client['environment'];
}

function UsageLine({
  label,
  used,
  limit,
  percentage,
}: Readonly<{
  label: string;
  used: number;
  limit: number;
  percentage: number;
}>) {
  const tone: MetricMeterTone = percentage >= 95 ? 'danger' : percentage >= 80 ? 'warning' : 'primary';
  return (
    <div style={{ marginBottom: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
        <Text strong>{label}</Text>
        <Text type="tertiary">
          {limit > 0 ? `${used.toLocaleString()} / ${limit.toLocaleString()} · ${Math.round(percentage)}%` : '不限'}
        </Text>
      </div>
      {limit > 0 && (
        <MetricMeter
          value={percentage}
          label={`${label}用量`}
          valueText={`${used} / ${limit}，${Math.round(percentage)}%`}
          tone={tone}
        />
      )}
    </div>
  );
}

export default function MyAppsPage() {
  const navigate = useNavigate();
  const { sort, sortColumn, changeSort } = useServerTableSort(oauth2ClientSortFields, { urlKey: 'list' });
  const page = useListPage({
    urlKey: 'list',
    extraQuery: sort,
    contract: developerAppContract,
    useList: useMyAppList,
    table: { empty: '还没有应用，创建一个沙箱应用开始接入' },
  });
  const { tableProps } = page;
  const [secret, setSecret] = useState<{ clientId: string; value: string; previousValidUntil?: string } | null>(null);
  const [usageApp, setUsageApp] = useState<OAuth2Client | null>(null);

  const scopesQuery = useOAuth2ApiScopes();
  const scopes = scopesQuery.data ?? [];
  const quotaQuery = useMyAppQuota(usageApp?.id, Boolean(usageApp));
  const saveMutation = useSaveMyApp();
  const deleteMutation = useDeleteMyApp();
  const submitMutation = useSubmitMyApp();
  const rotateMutation = useRotateMyAppSecret();
  const modal = useEditModal<OAuth2Client, FormValues>({
    save: saveMutation,
    useDetail: useMyAppDetail,
    defaults: {
      redirectUris: [],
      allowedScopes: ['openid', 'profile'],
      grantTypes: ['authorization_code', 'refresh_token'],
      isPublic: false,
      signEnabled: true,
      ipAllowlist: [],
      environment: 'sandbox',
    },
    // 记录里的 null 描述 / Logo 在表单中视为未填；授权类型按常量目录收窄
    toValues: (record) => ({
      name: record.name,
      description: record.description ?? undefined,
      logoUrl: record.logoUrl ?? undefined,
      redirectUris: record.redirectUris,
      allowedScopes: record.allowedScopes,
      grantTypes: record.grantTypes.flatMap((type) => enumValueOf(OAUTH2_GRANT_TYPES, type) ?? []),
      isPublic: record.isPublic,
      signEnabled: record.signEnabled,
      ipAllowlist: record.ipAllowlist,
      environment: record.environment,
    }),
    // 跨字段互斥规则前置到保存前（与服务端 validateClientConfiguration 同文案同顺序），避免提交后才以 Toast 报错
    beforeSave: (values) => {
      if (values.grantTypes.includes('authorization_code') && values.redirectUris.length === 0) {
        Toast.error('授权码模式至少需要一个回调 URL');
        abortSubmit();
      }
      const unsafeRedirect = values.redirectUris.find((uri) => !isSafeOAuthRedirectUri(uri));
      if (unsafeRedirect) {
        Toast.error(`回调 URL 仅允许 HTTPS、localhost HTTP 或安全的自定义协议：${unsafeRedirect}`);
        abortSubmit();
      }
      const invalidIp = values.ipAllowlist.find((entry) => !isValidIpOrCidr(entry));
      if (invalidIp) {
        Toast.error(`无效的 IP/CIDR：${invalidIp}`);
        abortSubmit();
      }
      if (values.isPublic && values.grantTypes.includes('client_credentials')) {
        Toast.error('公开客户端不支持 client_credentials');
        abortSubmit();
      }
      if (values.grantTypes.includes('refresh_token') && !values.grantTypes.includes('authorization_code')) {
        Toast.error('refresh_token 必须与 authorization_code 同时启用');
        abortSubmit();
      }
      if (values.isPublic && values.signEnabled) {
        Toast.error('公开客户端没有密钥，无法启用 HMAC 签名');
        abortSubmit();
      }
      return values;
    },
    onSaved: (result) => {
      if ('clientSecret' in result && typeof result.clientSecret === 'string' && result.clientSecret) {
        setSecret({ clientId: result.clientId, value: result.clientSecret });
      }
    },
    successMessage: ({ isEdit }) => (isEdit ? '应用已更新并回到草稿状态' : '创建成功'),
    labelWidth: 140,
  });

  const rotateSecret = async (app: OAuth2Client) => {
    const result = await rotateMutation.mutateAsync({ params: { id: app.id } });
    setSecret({
      clientId: result.clientId,
      value: result.clientSecret,
      previousValidUntil: result.previousValidUntil,
    });
  };

  const operationColumn = useCrudOperationColumn<OAuth2Client>({
    edit: modal,
    remove: (app) => deleteMutation.mutateAsync({ params: { id: app.id } }),
    hidden: { edit: (app) => app.reviewStatus === 'pending', remove: (app) => app.reviewStatus === 'pending' },
    title: '确认删除应用？',
    successMessage: '应用已删除',
    extraBetween: (app) => [
      { key: 'usage', label: '用量', onClick: () => setUsageApp(app) },
      {
        key: 'submit',
        label: '提交审核',
        hidden: !['draft', 'rejected'].includes(app.reviewStatus),
        onClick: () => {
          Modal.confirm({
            title: '提交应用审核？',
            content: '审核期间将暂时无法修改应用配置。',
            onOk: async () => {
              await submitMutation.mutateAsync({ params: { id: app.id } });
              Toast.success('已提交审核');
            },
          });
        },
      },
      {
        key: 'debug',
        label: '在线调试',
        onClick: () => void navigate({ href: `/open-platform/debug?appId=${app.id}` }),
      },
      {
        key: 'rotate',
        label: '轮换密钥',
        hidden: app.isPublic,
        onClick: () => {
          Modal.confirm({
            title: '轮换应用密钥？',
            content: '旧密钥将在宽限期内继续有效，已颁发令牌会被撤销。',
            onOk: () => rotateSecret(app),
          });
        },
      },
    ],
    width: 180,
    desktopInlineKeys: ['edit', 'usage'],
  });

  const columns: ColumnProps<OAuth2Client>[] = [
    { title: '应用名称', dataIndex: 'name', ...sortColumn('name'), minWidth: 240, render: renderEllipsis },
    copyableNoColumn('Client ID', 'clientId', { width: 270 }),
    openAppEnvironmentColumn(),
    openAppReviewStatusColumn(),
    openAppScopesColumn(),
    { ...dateTimeColumn('创建时间', 'createdAt'), ...sortColumn('createdAt') },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      fixed: 'right',
      render: renderEnabledStatusTag,
    },
    operationColumn,
  ];

  return (
    <div className="page-container">
      <ListSearchToolbar
        page={page}
        filters={['keyword', 'environment', 'reviewStatus']}
        create={<CreateButton onClick={modal.openCreate}>创建应用</CreateButton>}
        actionTitle="应用操作"
      />
      <ConfigurableTable<OAuth2Client>
        columns={columns}
        onChange={(change) => changeSort(change, page.resetPage)}
        {...tableProps}
      />

      <EditFormSheet modal={modal} title={modal.isEdit ? '编辑我的应用' : '创建应用'} width={800}>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Input field="name" label="应用名称" rules={[{ required: true, message: '请输入应用名称' }]} />
          </Col>
          <Col span={12}>
            <Form.Select
              field="environment"
              label="环境"
              optionList={OPEN_APP_ENVIRONMENT_OPTIONS}
              rules={[{ required: true, message: '请选择环境' }]}
              style={{ width: '100%' }}
            />
          </Col>
        </Row>
        <Form.TagInput field="redirectUris" label="回调 URL" placeholder="授权码模式必填，输入后回车" />
        {scopesQuery.isError && (
          <Banner
            type="danger"
            closeIcon={null}
            description={
              <span>
                Scope 列表加载失败，无法选择授权范围。{' '}
                <Button size="small" theme="solid" type="danger" onClick={() => void scopesQuery.refetch()}>
                  重试
                </Button>
              </span>
            }
            style={{ marginBottom: 12 }}
          />
        )}
        <Form.CheckboxGroup
          field="allowedScopes"
          label="允许 Scope"
          direction="horizontal"
          rules={[{ required: true, message: '请选择 Scope' }]}
        >
          {scopes.map((scope) => (
            <Checkbox key={scope.code} value={scope.code}>
              {scope.name}
            </Checkbox>
          ))}
        </Form.CheckboxGroup>
        {scopesQuery.isFetching && scopes.length === 0 && (
          <Text type="tertiary" size="small">
            Scope 加载中…
          </Text>
        )}
        <Form.CheckboxGroup
          field="grantTypes"
          label="授权类型"
          direction="horizontal"
          rules={[{ required: true, message: '请选择授权类型' }]}
        >
          {OAUTH2_GRANT_TYPES.map((value) => (
            <Checkbox key={value} value={value}>
              {OAUTH2_GRANT_TYPE_LABELS[value]}
            </Checkbox>
          ))}
        </Form.CheckboxGroup>
        <Row gutter={16}>
          <Col span={24}>
            <Form.Switch field="isPublic" label="公开客户端" extraText="公开客户端必须使用 PKCE S256" />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={24}>
            <Form.Switch
              field="signEnabled"
              label="AppKey 签名通道"
              extraText="开启后可用 AppKey + HMAC 签名调用；关闭则仅支持 OAuth2 Bearer"
            />
          </Col>
        </Row>
        <Form.Input field="logoUrl" label="Logo URL" />
        <Form.TagInput field="ipAllowlist" label="IP 白名单" placeholder="IP 或 CIDR，留空不限制" />
        <Form.TextArea field="description" label="应用描述" rows={3} />
      </EditFormSheet>

      <Modal
        title="请立即保存应用密钥"
        visible={Boolean(secret)}
        onCancel={() => setSecret(null)}
        closeOnEsc={false}
        maskClosable={false}
        footer={
          <Button type="primary" onClick={() => setSecret(null)}>
            我已保存
          </Button>
        }
      >
        <Banner
          type="warning"
          description="密钥仅显示一次。请存入服务端密钥管理系统，不要写入前端代码或代码仓库。"
          style={{ marginBottom: 16 }}
        />
        {secret?.previousValidUntil && (
          <Banner
            type="info"
            description={`旧密钥有效至 ${secret.previousValidUntil}，请在宽限期内完成切换。`}
            style={{ marginBottom: 16 }}
          />
        )}
        <Text strong>Client ID</Text>
        <Paragraph copyable style={{ wordBreak: 'break-all', padding: 8, background: 'var(--semi-color-fill-0)' }}>
          {secret?.clientId}
        </Paragraph>
        <Text strong>Client Secret</Text>
        <Paragraph copyable style={{ wordBreak: 'break-all', padding: 8, background: 'var(--semi-color-fill-0)' }}>
          {secret?.value}
        </Paragraph>
      </Modal>

      <SideSheet
        title={`实时配额用量 - ${usageApp?.name ?? ''}`}
        visible={Boolean(usageApp)}
        onCancel={() => setUsageApp(null)}
        width={520}
      >
        {quotaQuery.data?.environment === 'sandbox' && (
          <Banner type="info" description="沙箱应用不消耗生产配额（支付接口除外）。" style={{ marginBottom: 20 }} />
        )}
        {quotaQuery.isError ? (
          <Banner
            type="danger"
            closeIcon={null}
            description={
              <span>
                {`配额用量加载失败（${quotaQuery.error instanceof Error ? quotaQuery.error.message : '未知错误'}）。 `}
                <Button size="small" theme="solid" type="danger" onClick={() => void quotaQuery.refetch()}>
                  重试
                </Button>
              </span>
            }
          />
        ) : quotaQuery.isFetching && !quotaQuery.data ? (
          <PageLoading inline />
        ) : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 20 }}>
              <Activity size={16} />
              <Text>{quotaQuery.data?.planName ?? '默认套餐'} · 每 10 秒自动刷新</Text>
            </div>
            <UsageLine label="当前 QPS" {...(quotaQuery.data?.qps ?? { used: 0, limit: 0, percentage: 0 })} />
            <UsageLine label="今日调用" {...(quotaQuery.data?.daily ?? { used: 0, limit: 0, percentage: 0 })} />
            <UsageLine label="本月调用" {...(quotaQuery.data?.monthly ?? { used: 0, limit: 0, percentage: 0 })} />
          </>
        )}
      </SideSheet>
    </div>
  );
}
