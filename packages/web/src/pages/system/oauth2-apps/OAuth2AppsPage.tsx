import { oauth2ClientSortFields } from '@zenith/shared/open-platform';
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import {
  Button,
  Tag,
  Modal,
  Form,
  Toast,
  Typography,
  Checkbox,
  Banner,
  Row,
  Col,
  TextArea,
  Spin,
} from '@douyinfe/semi-ui';
import { enumValueOf } from '@zenith/shared/core';
import {
  OAUTH2_GRANT_TYPE_LABELS,
  OAUTH2_GRANT_TYPES,
  OAUTH2_SCOPE_LABELS,
  OAUTH2_SCOPES,
  OIDC_SIGNING_KEY_STATUS_LABELS,
  OPEN_APP_ENVIRONMENT_OPTIONS,
  oauth2ClientContract,
  type OidcSigningKey,
} from '@zenith/shared/open-platform';
import type { OAuth2Client, OAuth2GrantType } from '@zenith/shared/open-platform';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { useServerTableSort, copyableNoColumn, createdAtColumn, overflowTagColumn } from '@/utils/table-columns';
import {
  openAppEnvironmentColumn,
  openAppReviewStatusColumn,
  openAppScopesColumn,
} from '../../open-platform/open-app-columns';
import ConfigurableTable from '@/components/ConfigurableTable';
import { ListSearchToolbar, useStatusToggle, useCrudOperationColumn } from '@/components/list-page';
import { usePermission } from '@/hooks/usePermission';
import { useEditModal } from '@/hooks/useEditModal';
import {
  useDeleteOAuth2App,
  useOAuth2ApiScopes,
  useOAuth2AppDetail,
  useOAuth2AppList,
  useOAuth2RatePlans,
  useOidcSigningKeys,
  useRotateOidcSigningKey,
  useRegenerateOAuth2AppSecret,
  useReviewOAuth2App,
  useSaveOAuth2App,
  type SaveOAuth2AppValues,
} from '@/hooks/queries/oauth2-apps';
import { useDictItems } from '@/hooks/useDictItems';
import { CreateButton } from '@/components/toolbar-controls';
import { confirmDanger } from '@/utils/confirm';
import { useListPage } from '@/hooks/useListPage';
import { EditFormSheet } from '@/components/EditFormModal';
import { AppModal } from '@/components/AppModal';
import { ModalFooter } from '@/components/ModalFooter';
import SamlServiceProvidersModal from './SamlServiceProvidersModal';

const { Text, Paragraph } = Typography;

type FormValues = {
  name: string;
  description?: string;
  logoUrl?: string;
  redirectUris: string[];
  postLogoutRedirectUris: string[];
  backchannelLogoutUri?: string;
  allowedScopes: string[];
  requireConsent: boolean;
  grantTypes: OAuth2GrantType[];
  isPublic: boolean;
  ratePlanId?: number | null;
  signEnabled?: boolean;
  ipAllowlist: string[];
  environment: 'production' | 'sandbox';
  status?: 'enabled' | 'disabled';
};

type OAuth2ClientSaved = OAuth2Client & {
  clientSecret?: string;
};

export default function OAuth2AppsPage() {
  const navigate = useNavigate();
  const { options: statusOptions } = useDictItems('common_status');
  const { hasPermission } = usePermission();
  const canManage = hasPermission('system:oauth2-apps:manage');
  const toggleStatusMutation = useSaveOAuth2App();
  const status = useStatusToggle<OAuth2Client>({
    toggle: (record, enabled) =>
      toggleStatusMutation.mutateAsync({ id: record.id, values: { status: enabled ? 'enabled' : 'disabled' } }),
    confirmDisable: (record) => ({
      title: '确认禁用',
      content: `禁用后「${record.name}」将无法进行 OAuth2 授权，确认禁用？`,
    }),
    disabled: !canManage,
    messages: { disabled: '已禁用' },
  });
  const { sort, sortColumn, changeSort } = useServerTableSort(oauth2ClientSortFields, { urlKey: 'list' });
  const page = useListPage({
    urlKey: 'list',
    extraQuery: sort,
    contract: oauth2ClientContract,
    useList: useOAuth2AppList,
  });
  const { tableProps } = page;

  // 一次性 Secret 展示
  const [secretModal, setSecretModal] = useState(false);
  const [oneTimeSecret, setOneTimeSecret] = useState('');
  const [oneTimeClientId, setOneTimeClientId] = useState('');
  const [previousValidUntil, setPreviousValidUntil] = useState('');
  const [signingKeysVisible, setSigningKeysVisible] = useState(false);
  const [samlProvidersVisible, setSamlProvidersVisible] = useState(false);
  const signingKeysQuery = useOidcSigningKeys(signingKeysVisible);
  const rotateSigningKeyMutation = useRotateOidcSigningKey();

  const ratePlans = useOAuth2RatePlans().data ?? [];
  const scopeOptions = useOAuth2ApiScopes().data ?? [];
  const saveMutation = useSaveOAuth2App();
  const appModal = useEditModal<OAuth2ClientSaved, FormValues, SaveOAuth2AppValues>({
    entityName: ' OAuth2 应用',
    save: saveMutation,
    useDetail: useOAuth2AppDetail,
    defaults: {
      isPublic: false,
      signEnabled: false,
      ipAllowlist: [],
      environment: 'production',
      allowedScopes: ['openid', 'profile'],
      grantTypes: ['authorization_code', 'refresh_token'],
      postLogoutRedirectUris: [],
      requireConsent: true,
    },
    // 记录里的 null 描述 / Logo / 套餐在表单中视为未填；授权类型按常量目录收窄
    toValues: (app) => ({
      name: app.name,
      description: app.description ?? undefined,
      logoUrl: app.logoUrl ?? undefined,
      redirectUris: app.redirectUris,
      postLogoutRedirectUris: app.postLogoutRedirectUris,
      backchannelLogoutUri: app.backchannelLogoutUri ?? undefined,
      allowedScopes: app.allowedScopes,
      requireConsent: app.requireConsent,
      grantTypes: app.grantTypes.flatMap((type) => enumValueOf(OAUTH2_GRANT_TYPES, type) ?? []),
      isPublic: app.isPublic,
      ratePlanId: app.ratePlanId ?? undefined,
      signEnabled: app.signEnabled,
      ipAllowlist: app.ipAllowlist,
      environment: app.environment,
      status: app.status,
    }),
    beforeSave: (values) => ({
      ...values,
      ratePlanId: values.ratePlanId ?? null,
      signEnabled: values.signEnabled ?? false,
      backchannelLogoutUri: values.backchannelLogoutUri ?? '',
    }),
    onSaved: (saved, { isEdit }) => {
      if (!isEdit && saved.clientSecret) {
        setOneTimeClientId(String(saved.clientId));
        setOneTimeSecret(saved.clientSecret);
        setPreviousValidUntil('');
        setSecretModal(true);
      }
    },
    labelWidth: 140,
  });
  const editing = appModal.editing;
  const deleteMutation = useDeleteOAuth2App();
  const regenerateMutation = useRegenerateOAuth2AppSecret();
  const reviewMutation = useReviewOAuth2App();

  // ─── 重置 Secret ────────────────────────────────────────────────────────
  async function handleRegenerate(row: OAuth2Client) {
    const result = await regenerateMutation.mutateAsync({ params: { id: row.id } });
    if (result.clientSecret) {
      setOneTimeClientId(result.clientId);
      setOneTimeSecret(result.clientSecret);
      setPreviousValidUntil(result.previousValidUntil);
      setSecretModal(true);
    }
  }

  /**
   * 审核操作。
   *
   * 通过与驳回都是不可逆的流程动作，必须显式确认；驳回还必须写明原因——
   * 开发者只看到「已驳回」而不知道改什么，等于把审核流程卡死。
   */
  const [reviewTarget, setReviewTarget] = useState<OAuth2Client | null>(null);
  const [reviewComment, setReviewComment] = useState('');

  async function handleApprove(record: OAuth2Client) {
    await reviewMutation.mutateAsync({ params: { id: record.id }, body: { action: 'approve' } });
    Toast.success('审核已通过');
  }

  async function handleReject() {
    if (!reviewTarget) return;
    const comment = reviewComment.trim();
    if (!comment) {
      Toast.warning('请填写驳回原因');
      return;
    }
    await reviewMutation.mutateAsync({ params: { id: reviewTarget.id }, body: { action: 'reject', comment } });
    Toast.success('应用已驳回，审核意见已通知开发者');
    setReviewTarget(null);
    setReviewComment('');
  }

  const operationColumn = useCrudOperationColumn<OAuth2Client>({
    edit: appModal,
    remove: (record) => deleteMutation.mutateAsync({ params: { id: record.id } }),
    allow: { remove: canManage },
    title: '确定要删除此应用吗？',
    content: '删除后不可恢复',
    extra: (record) => [
      {
        key: 'detail',
        label: '详情',
        onClick: () => void navigate({ href: `/system/oauth2-apps/${record.id}` }),
      },
    ],
    extraBetween: (record) => [
      {
        key: 'approve',
        label: '通过',
        hidden: !canManage || record.reviewStatus !== 'pending',
        onClick: () => {
          Modal.confirm({
            title: '通过应用审核？',
            content: `「${record.name}」通过后即可调用开放 API。`,
            onOk: () => handleApprove(record),
          });
        },
      },
      {
        key: 'reject',
        label: '驳回',
        danger: true,
        hidden: !canManage || record.reviewStatus !== 'pending',
        onClick: () => {
          setReviewComment('');
          setReviewTarget(record);
        },
      },
      {
        key: 'regenerate',
        label: '重置 Secret',
        hidden: !canManage || record.isPublic,
        onClick: () => {
          confirmDanger({
            title: '重置 client_secret？此操作不可撤销',
            onOk: () => {
              void handleRegenerate(record);
            },
          });
        },
      },
    ],
    width: 180,
    desktopInlineKeys: ['detail', 'edit'],
  });

  const columns: ColumnProps<OAuth2Client>[] = [
    { title: 'ID', dataIndex: 'id', width: 60 },
    {
      title: '应用名称',
      dataIndex: 'name',
      ...sortColumn('name'),
      minWidth: 160,
      render: (v: string) => (
        <Text ellipsis={{ showTooltip: true }} style={{ maxWidth: 150 }}>
          {v}
        </Text>
      ),
    },
    copyableNoColumn('Client ID', 'clientId', { width: 260 }),
    {
      title: 'Secret 前缀',
      dataIndex: 'clientSecretPrefix',
      width: 140,
      render: (v: string | null) => v ?? <Text type="tertiary">（公开客户端）</Text>,
    },
    overflowTagColumn<OAuth2Client>({
      title: '授权类型',
      dataIndex: 'grantTypes',
      width: 200,
      contentWidth: 168,
      maxTagCount: 2,
      getItems: (v) =>
        ((v as string[] | undefined) ?? []).map((t) => ({
          key: t,
          label: OAUTH2_GRANT_TYPE_LABELS[t as keyof typeof OAUTH2_GRANT_TYPE_LABELS] ?? t,
        })),
      tagSize: 'small',
      popoverWidth: 200,
      empty: null,
    }),
    openAppScopesColumn({ title: '权限范围', width: 220, color: 'blue' }),
    openAppEnvironmentColumn(),
    openAppReviewStatusColumn({ title: '审核', width: 100 }),
    {
      title: '限流套餐',
      dataIndex: 'ratePlanId',
      width: 120,
      render: (v: number | null) => {
        const p = ratePlans.find((rp) => rp.id === v);
        return p ? (
          <Tag color="green" size="small">
            {p.name}
          </Tag>
        ) : (
          <Text type="tertiary">默认</Text>
        );
      },
    },
    {
      title: '签名通道',
      dataIndex: 'signEnabled',
      width: 100,
      render: (v: boolean) =>
        v ? (
          <Tag color="orange" size="small">
            已开启
          </Tag>
        ) : (
          <Text type="tertiary">仅 Bearer</Text>
        ),
    },
    { ...createdAtColumn, ...sortColumn('createdAt') },
    status.column(),
    operationColumn,
  ];

  return (
    <div className="page-container">
      <ListSearchToolbar
        page={page}
        filters={['keyword', 'environment', 'reviewStatus']}
        create={canManage && <CreateButton onClick={appModal.openCreate} />}
        actions={
          <>
            <Button onClick={() => setSigningKeysVisible(true)}>OIDC 签名密钥</Button>
            <Button onClick={() => setSamlProvidersVisible(true)}>SAML 服务提供方</Button>
          </>
        }
        actionTitle="应用操作"
      />

      <ConfigurableTable<OAuth2Client>
        columns={columns}
        empty="暂无数据"
        onChange={(change) => changeSort(change, page.resetPage)}
        {...tableProps}
      />

      <EditFormSheet modal={appModal} width={800}>
        {/* 必填：应用名称（全宽） */}
        <Row gutter={16}>
          <Col span={24}>
            <Form.Input
              field="name"
              label="应用名称"
              placeholder="请输入应用名称"
              rules={[{ required: true, message: '应用名称不能为空' }]}
            />
          </Col>
        </Row>
        {/* 必填：回调 URL（全宽） */}
        <Row gutter={16}>
          <Col span={24}>
            <Form.TagInput
              field="redirectUris"
              label="回调 URL"
              placeholder="输入后回车添加"
              rules={[{ required: true, message: '至少填写一个回调 URL' }]}
            />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={24}>
            <Form.TagInput
              field="postLogoutRedirectUris"
              label="登出后回跳 URL"
              placeholder="输入后回车添加（OIDC RP-Initiated Logout 白名单）"
            />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={24}>
            <Form.Input
              field="backchannelLogoutUri"
              label="Back-Channel Logout URL"
              placeholder="https://app.example.com/oidc/backchannel-logout"
            />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={24}>
            <Form.Switch
              field="requireConsent"
              label="需要用户同意"
              extraText="关闭后首次授权也自动同意；建议保持开启"
            />
          </Col>
        </Row>
        {/* 必填：允许的 scope（全宽） */}
        <Row gutter={16}>
          <Col span={24}>
            <Form.CheckboxGroup
              field="allowedScopes"
              label="允许的 scope"
              direction="horizontal"
              rules={[{ required: true, message: '至少选择一个' }]}
            >
              {(scopeOptions.length
                ? scopeOptions.map((s) => ({ value: s.code, label: `${s.name}（${s.code}）` }))
                : OAUTH2_SCOPES.map((s) => ({ value: s, label: OAUTH2_SCOPE_LABELS[s] ?? s }))
              ).map((o) => (
                <Checkbox key={o.value} value={o.value}>
                  {o.label}
                </Checkbox>
              ))}
            </Form.CheckboxGroup>
          </Col>
        </Row>
        {/* 必填：授权类型（全宽） */}
        <Row gutter={16}>
          <Col span={24}>
            <Form.CheckboxGroup
              field="grantTypes"
              label="授权类型"
              direction="horizontal"
              rules={[{ required: true, message: '至少选择一种' }]}
            >
              {OAUTH2_GRANT_TYPES.map((t) => (
                <Checkbox key={t} value={t}>
                  {OAUTH2_GRANT_TYPE_LABELS[t]}
                </Checkbox>
              ))}
            </Form.CheckboxGroup>
          </Col>
        </Row>
        {/* 可选：Logo URL（全宽） */}
        <Row gutter={16}>
          <Col span={24}>
            <Form.Input field="logoUrl" label="Logo URL" placeholder="https://example.com/logo.png" />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={12}>
            <Form.Select
              field="environment"
              label="运行环境"
              optionList={OPEN_APP_ENVIRONMENT_OPTIONS}
              style={{ width: '100%' }}
              rules={[{ required: true, message: '请选择运行环境' }]}
            />
          </Col>
        </Row>
        {/* 可选：公开客户端 + 状态（编辑时） */}
        <Row gutter={16}>
          <Col span={editing ? 12 : 24}>
            <Form.Switch field="isPublic" label="公开客户端" extraText="不使用 client_secret，需配合 PKCE" />
          </Col>
          {editing && (
            <Col span={12}>
              <Form.Select
                field="status"
                label="状态"
                style={{ width: '100%' }}
                optionList={statusOptions}
                rules={[{ required: true, message: '请选择状态' }]}
              />
            </Col>
          )}
        </Row>
        {/* 开放平台：限流套餐 */}
        <Row gutter={16}>
          <Col span={12}>
            <Form.Select
              field="ratePlanId"
              label="限流套餐"
              placeholder="默认套餐"
              showClear
              style={{ width: '100%' }}
              optionList={ratePlans.map((p) => ({
                value: p.id,
                label: `${p.name}（${p.qpsLimit > 0 ? `${p.qpsLimit}/s` : '不限'}）`,
              }))}
            />
          </Col>
        </Row>
        {/* 开放平台：签名通道（单独一行） */}
        <Row gutter={16}>
          <Col span={24}>
            <Form.Switch
              field="signEnabled"
              label="AppKey 签名通道"
              extraText="开启后可用 AppKey + HMAC 签名调用（签名强制）；关闭则仅支持 OAuth2 Bearer 令牌"
            />
          </Col>
        </Row>
        <Row gutter={16}>
          <Col span={24}>
            <Form.TagInput
              field="ipAllowlist"
              label="IP 白名单"
              placeholder="输入 IP 或 CIDR 后回车；留空表示不限制"
              extraText="示例：203.0.113.10、10.0.0.0/8、2001:db8::/32"
            />
          </Col>
        </Row>
        {/* 可选：应用描述（全宽，放最后） */}
        <Row gutter={16}>
          <Col span={24}>
            <Form.TextArea field="description" label="应用描述" placeholder="请输入描述（可选）" rows={2} />
          </Col>
        </Row>
      </EditFormSheet>

      {/* 一次性 Secret 展示弹窗 */}
      <Modal
        title="请复制保存 client_secret"
        visible={secretModal}
        onCancel={() => setSecretModal(false)}
        footer={
          <Button type="primary" onClick={() => setSecretModal(false)}>
            我已复制，关闭
          </Button>
        }
        closeOnEsc={false}
        maskClosable={false}
      >
        <Banner
          type="warning"
          description="此 client_secret 仅显示一次，关闭后将无法再次查看。请立即复制并妥善保存。"
          style={{ marginBottom: 16 }}
        />
        {previousValidUntil && (
          <Banner
            type="info"
            description={`旧密钥在 ${previousValidUntil} 前仍可用于验签和换取令牌，请在此之前完成切换。`}
            style={{ marginBottom: 16 }}
          />
        )}
        <div style={{ marginBottom: 8 }}>
          <Text strong>Client ID：</Text>
        </div>
        <Paragraph
          copyable
          style={{
            wordBreak: 'break-all',
            background: 'var(--semi-color-fill-0)',
            padding: 8,
            borderRadius: 'var(--semi-border-radius-small)',
          }}
        >
          {oneTimeClientId}
        </Paragraph>
        <div style={{ marginTop: 12, marginBottom: 8 }}>
          <Text strong>Client Secret：</Text>
        </div>
        <Paragraph
          copyable
          style={{
            wordBreak: 'break-all',
            background: 'var(--semi-color-fill-0)',
            padding: 8,
            borderRadius: 'var(--semi-border-radius-small)',
          }}
        >
          {oneTimeSecret}
        </Paragraph>
      </Modal>

      {/* 驳回审核：必须填写原因，内容会通知到开发者 */}
      <Modal
        title="驳回应用审核"
        visible={!!reviewTarget}
        closeOnEsc
        onCancel={() => {
          setReviewTarget(null);
          setReviewComment('');
        }}
        onOk={() => void handleReject()}
        okText="确认驳回"
        okButtonProps={{ type: 'danger', loading: reviewMutation.isPending }}
      >
        <Banner
          type="info"
          description={`「${reviewTarget?.name ?? ''}」将被驳回，审核意见会通知到应用负责人。`}
          style={{ marginBottom: 16 }}
        />
        <div style={{ marginBottom: 8 }}>
          <Text strong>驳回原因</Text>
          <Text type="danger"> *</Text>
        </div>
        <TextArea
          value={reviewComment}
          onChange={setReviewComment}
          placeholder="说明需要开发者修改的内容，例如：回调地址必须使用 HTTPS，且申请的 scope 超出实际业务范围"
          maxCount={500}
          rows={4}
          autoFocus
        />
      </Modal>

      <AppModal
        title="OIDC Provider 签名密钥"
        visible={signingKeysVisible}
        onCancel={() => setSigningKeysVisible(false)}
        width={760}
        footer={
          <ModalFooter
            cancelText="关闭"
            onCancel={() => setSigningKeysVisible(false)}
            okText="轮换签名密钥"
            okType="warning"
            loading={rotateSigningKeyMutation.isPending}
            disabled={!canManage}
            onOk={() => {
              Modal.confirm({
                title: '轮换 OIDC 签名密钥？',
                content: '新签发的 ID Token 将使用新密钥签名；旧密钥进入过渡期继续发布到 JWKS，已签发令牌可继续验签。',
                onOk: () => rotateSigningKeyMutation.mutateAsync({}),
              });
            }}
          />
        }
      >
        <Text type="tertiary" style={{ display: 'block', marginBottom: 12 }}>
          Discovery 地址：/api/oauth2/.well-known/openid-configuration，JWKS 地址：/api/oauth2/jwks。
          私钥仅加密存储，接口只返回公钥发布状态。
        </Text>
        {signingKeysQuery.isLoading ? (
          <Spin />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {(signingKeysQuery.data ?? []).map((key: OidcSigningKey) => (
              <div
                key={key.kid}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '8px 12px',
                  border: '1px solid var(--semi-color-border)',
                  borderRadius: 'var(--semi-border-radius-medium)',
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <Text strong style={{ display: 'block', wordBreak: 'break-all' }}>
                    {key.kid}
                  </Text>
                  <Text type="tertiary" size="small">
                    {key.alg} · 创建于 {key.createdAt}
                    {key.publishedUntil ? ` · 发布至 ${key.publishedUntil}` : ''}
                  </Text>
                </div>
                <Tag color={key.status === 'active' ? 'green' : key.status === 'verifying' ? 'orange' : 'grey'}>
                  {OIDC_SIGNING_KEY_STATUS_LABELS[key.status]}
                </Tag>
              </div>
            ))}
          </div>
        )}
      </AppModal>

      <SamlServiceProvidersModal
        visible={samlProvidersVisible}
        canManage={canManage}
        onClose={() => setSamlProvidersVisible(false)}
      />
    </div>
  );
}
