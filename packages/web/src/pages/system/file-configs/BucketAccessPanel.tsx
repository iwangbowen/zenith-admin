import { useState, type ReactNode } from 'react';
import { Button, RadioGroup, SideSheet, Space, Tag, Typography } from '@douyinfe/semi-ui';
import { Globe, Lock, RefreshCw, ShieldAlert, ShieldCheck, ShieldQuestion, TriangleAlert } from 'lucide-react';
import {
  AZURE_CONTAINER_ACCESS_LABELS,
  AZURE_CONTAINER_ACCESS_OPTIONS,
  FILE_BUCKET_ACL_LABELS,
  FILE_BUCKET_ACL_OPTIONS,
  type AzureContainerAccessLevel,
  type FileBucketAccessInfo,
  type FileBucketAcl,
  type FileStorageProvider,
  type UpdateFileBucketAccess,
  type fileStorageConfigContract,
} from '@zenith/shared/platform';
import type { OutputOf } from '@zenith/shared/core';
import './BucketAccessPanel.css';

const { Text } = Typography;

export interface BucketAccessSupport {
  probe: boolean;
  aclOptions: readonly FileBucketAcl[];
  setBlockPublicAccess: boolean;
}

interface BucketAccessBaseProps {
  info: FileBucketAccessInfo | null;
  canManage: boolean;
  probeLoading: boolean;
  updateLoading: boolean;
  error?: string | null;
  support: BucketAccessSupport | undefined;
  cors?: {
    origin: string;
    requestHeaders: readonly string[];
    exposeHeaders: readonly string[];
    serviceLevel: boolean;
    result?: OutputOf<typeof fileStorageConfigContract.probeUploadCors>;
    probeFailed: boolean;
  };
}

export interface BucketAccessSummaryProps extends BucketAccessBaseProps {
  onProbe: () => void;
  onManage: () => void;
}

export interface BucketAccessPanelProps extends BucketAccessBaseProps {
  provider: FileStorageProvider;
  visible: boolean;
  onClose: () => void;
  onProbe: () => void;
  onChangeAccess: (changes: UpdateFileBucketAccess) => void;
  onConfigureCors: () => void;
  onEditCors: () => void;
  editingCors: boolean;
}

type Tone = 'private' | 'public' | 'unknown';

function isKnown(info: FileBucketAccessInfo | null, error?: string | null): boolean {
  return Boolean(info?.checkedAt) && !error;
}

function toneOf(info: FileBucketAccessInfo | null, error?: string | null): Tone {
  if (!isKnown(info, error) || (info?.aclUnavailableReason && info.bucketAcl == null && info.policyPublic == null))
    return 'unknown';
  return info!.effectivePublic ? 'public' : 'private';
}

function VerdictIcon({ tone }: Readonly<{ tone: Tone }>) {
  if (tone === 'public') return <ShieldAlert size={22} />;
  if (tone === 'private') return <ShieldCheck size={22} />;
  return <ShieldQuestion size={22} />;
}

function verdictText(info: FileBucketAccessInfo | null, error?: string | null): string {
  if (error) return '探测失败';
  if (!isKnown(info)) return '尚未探测';
  if (toneOf(info, error) === 'unknown') return '匿名可读：未知';
  return info!.effectivePublic ? '匿名可读：是' : '匿名可读：否';
}

function verdictHint(info: FileBucketAccessInfo | null, error?: string | null): string {
  if (error) return '最近一次探测失败，请修复凭据或网络后重新探测。';
  if (!isKnown(info)) return '探测是只读操作，不会修改云端权限。';
  if (toneOf(info, error) === 'unknown') return info?.aclUnavailableReason ?? '';
  return info!.effectivePublic
    ? 'Bucket 当前允许匿名读取，请确认其中的数据都可以公开。'
    : 'Bucket 当前不允许匿名读取，业务文件仍按各自可见性访问。';
}

function CorsStatus({ cors }: Readonly<{ cors: NonNullable<BucketAccessBaseProps['cors']> }>) {
  const status = cors.result?.status;
  const color = status === 'allowed' ? 'green' : status === 'blocked' ? 'red' : 'grey';
  const label =
    status === 'allowed'
      ? '可直传'
      : status === 'blocked'
        ? '直传受阻'
        : status === 'unverified' || cors.probeFailed
          ? '未能确认'
          : '尚未探测';
  return (
    <Tag size="small" color={color}>
      CORS {label}
    </Tag>
  );
}

function aclLabel(info: FileBucketAccessInfo | null): string {
  if (info?.azurePublicAccess) return AZURE_CONTAINER_ACCESS_LABELS[info.azurePublicAccess];
  return info?.bucketAcl ? FILE_BUCKET_ACL_LABELS[info.bucketAcl] : '未知';
}

function booleanLabel(value: boolean | null | undefined, yes = '是', no = '否'): string {
  if (value === null || value === undefined) return '未知';
  return value ? yes : no;
}

/** 表单顶部的云端权限摘要：只展示结论，详细操作在独立面板中完成 */
export function BucketAccessSummary({
  info,
  canManage,
  probeLoading,
  updateLoading,
  error,
  support,
  cors,
  onProbe,
  onManage,
}: Readonly<BucketAccessSummaryProps>) {
  const known = isKnown(info, error);
  const tone = toneOf(info, error);
  const busy = probeLoading || updateLoading;

  return (
    <div className="bucket-access-summary" data-tone={tone}>
      <span className="bucket-access-summary__icon">
        <VerdictIcon tone={tone} />
      </span>
      <div className="bucket-access-summary__body">
        <div className="bucket-access-summary__title">
          <Text strong>{cors?.serviceLevel ? '云端存储权限' : '云端 Bucket 权限'}</Text>
          <Tag size="small" color={tone === 'public' ? 'red' : tone === 'private' ? 'green' : 'grey'}>
            {verdictText(info, error)}
          </Tag>
          {cors && <CorsStatus cors={cors} />}
        </div>
        <Text type="secondary" size="small" className="bucket-access-summary__meta">
          {error
            ? '云端状态未确认；请修复后重新探测'
            : known
              ? `Bucket ACL ${aclLabel(info)} · ${
                  info?.blockPublicAccess === null || info?.blockPublicAccess === undefined
                    ? '阻止公共访问未知'
                    : info.blockPublicAccess
                      ? '阻止公共访问开启'
                      : '阻止公共访问关闭'
                }${info?.checkedAt ? ` · 检测于 ${info.checkedAt}` : ''}`
              : '尚未探测；探测只读，不会修改云端权限'}
        </Text>
        {error && (
          <Text type="danger" size="small" className="bucket-access-summary__error">
            最近一次探测失败，可在权限面板中查看原因
          </Text>
        )}
        {!canManage && (
          <Text type="tertiary" size="small" className="bucket-access-summary__error">
            当前账号只能查看，不能修改云端权限
          </Text>
        )}
      </div>
      <div className="bucket-access-summary__actions">
        {(support?.probe || cors) && (
          <Button size="small" icon={<RefreshCw size={14} />} loading={probeLoading} disabled={busy} onClick={onProbe}>
            {known ? '重新探测' : '立即探测'}
          </Button>
        )}
        <Button size="small" type="primary" theme="solid" onClick={onManage}>
          管理权限
        </Button>
      </div>
    </div>
  );
}

function Fact({ label, children }: Readonly<{ label: string; children: ReactNode }>) {
  return (
    <div className="bucket-access-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function ActionRow({
  title,
  description,
  action,
}: Readonly<{ title: string; description: string; action: ReactNode }>) {
  return (
    <div className="bucket-access-action">
      <div className="bucket-access-action__text">
        <Text strong>{title}</Text>
        <Text type="secondary" size="small">
          {description}
        </Text>
      </div>
      {action}
    </div>
  );
}

function BucketAclEditor({
  provider,
  info,
  options,
  disabled,
  updating,
  onApply,
}: Readonly<{
  provider: FileStorageProvider;
  info: FileBucketAccessInfo | null;
  options: readonly FileBucketAcl[];
  disabled: boolean;
  updating: boolean;
  onApply: (changes: UpdateFileBucketAccess) => void;
}>) {
  const azure = provider === 'azure';
  const current = (azure ? info?.azurePublicAccess : info?.bucketAcl) ?? undefined;
  const [selected, setSelected] = useState<string | undefined>(current);
  const accountBlocked = info?.accountBlockPublicAccess === true;
  const bucketBlocked = info?.blockPublicAccess === true;
  const publicBlocked = accountBlocked || bucketBlocked;
  const optionList = azure
    ? AZURE_CONTAINER_ACCESS_OPTIONS
    : FILE_BUCKET_ACL_OPTIONS.filter(({ value }) => options.includes(value));
  const choice = optionList.find(({ value }) => value === selected)?.value;
  const unavailable = info?.aclUnavailableReason;
  const confirmDisabled =
    disabled || Boolean(unavailable) || !choice || choice === current || (publicBlocked && choice !== 'private');
  const helpText =
    choice === 'public-read-write'
      ? provider === 'cos'
        ? '匿名用户将获得此 Bucket 的完全控制权限。'
        : '匿名用户将获得此 Bucket 的读写权限。'
      : choice === 'container'
        ? '匿名用户可以读取 Blob，并列举此容器中的 Blob。'
        : choice === 'private'
          ? '取消 ACL 授予的匿名访问，已有访问策略仍会生效。'
          : choice
            ? '允许匿名读取，写入仍需授权。'
            : '选择要应用到云端的读写权限。';

  return (
    <div className="bucket-access-acl">
      <Text strong>{azure ? '容器访问级别' : 'Bucket 读写权限'}</Text>
      <RadioGroup
        aria-label={azure ? '容器访问级别' : 'Bucket 读写权限'}
        type="button"
        value={selected}
        options={optionList.map((option) => ({ ...option, disabled: publicBlocked && option.value !== 'private' }))}
        disabled={disabled || Boolean(unavailable)}
        onChange={(event) => setSelected(String(event.target.value))}
      />
      <Text type={choice === 'public-read-write' ? 'danger' : 'secondary'} size="small">
        {helpText}
      </Text>
      {(unavailable || publicBlocked) && (
        <Text type="warning" size="small">
          {unavailable ?? (accountBlocked ? '账号级阻止公共访问已开启。' : 'Bucket 级阻止公共访问已开启。')}
        </Text>
      )}
      <div className="bucket-access-acl__confirm">
        <Button
          size="small"
          theme="solid"
          type={choice === 'public-read-write' ? 'danger' : 'primary'}
          loading={updating}
          disabled={confirmDisabled}
          onClick={() => {
            if (!choice || confirmDisabled) return;
            onApply(
              azure ? { azurePublicAccess: choice as AzureContainerAccessLevel } : { acl: choice as FileBucketAcl },
            );
          }}
        >
          确认授权
        </Button>
      </div>
    </div>
  );
}

/** 独立的云端权限面板：探测与修改都在这里完成，不参与配置表单的「保存」 */
export function BucketAccessPanel({
  provider,
  visible,
  onClose,
  info,
  canManage,
  probeLoading,
  updateLoading,
  error,
  support,
  cors,
  onProbe,
  onChangeAccess,
  onConfigureCors,
  onEditCors,
  editingCors,
}: Readonly<BucketAccessPanelProps>) {
  const [confirmUnblock, setConfirmUnblock] = useState(false);
  const known = isKnown(info, error);
  const tone = toneOf(info, error);
  const busy = probeLoading || updateLoading;
  const reason = !canManage ? '需要 system:file:config:bucket-access 权限' : !known ? '请先成功探测当前权限' : null;
  const close = () => {
    setConfirmUnblock(false);
    onClose();
  };

  return (
    <SideSheet
      visible={visible}
      onCancel={close}
      title={cors?.serviceLevel ? '云端存储权限' : '云端 Bucket 权限'}
      width={560}
      closeOnEsc
      footer={
        <div className="bucket-access-acl__confirm">
          <Button onClick={close}>关闭</Button>
        </div>
      }
    >
      <div className="bucket-access-panel">
        <div className="bucket-access-warning">
          <TriangleAlert size={18} />
          <div>
            <Text strong>以下操作会立即应用到云存储</Text>
            <Text type="secondary" size="small">
              不受配置「保存」影响；新增配置使用当前表单凭据，权限变更会影响同一 Bucket 的其他应用。
            </Text>
          </div>
        </div>

        <section className="bucket-access-section">
          <div className="bucket-access-verdict" data-tone={tone}>
            <span className="bucket-access-verdict__icon">
              <VerdictIcon tone={tone} />
            </span>
            <div className="bucket-access-verdict__body">
              <Text strong className="bucket-access-verdict__title">
                {verdictText(info, error)}
              </Text>
              <Text type="secondary" size="small">
                {verdictHint(info, error)}
              </Text>
            </div>
          </div>

          <dl className="bucket-access-facts">
            <Fact label={provider === 'azure' ? '当前容器访问级别' : 'Bucket ACL'}>{aclLabel(info)}</Fact>
            <Fact label="Bucket 级阻止公共访问">{booleanLabel(info?.blockPublicAccess, '开启', '关闭')}</Fact>
            {info?.accountBlockPublicAccess !== null && info?.accountBlockPublicAccess !== undefined && (
              <Fact label="账号级阻止公共访问">{booleanLabel(info.accountBlockPublicAccess, '开启', '关闭')}</Fact>
            )}
            <Fact label="Bucket Policy 公共访问">{booleanLabel(info?.policyPublic, '是', '否')}</Fact>
            {info?.publicStatus !== null && info?.publicStatus !== undefined && (
              <Fact label="云端公共状态">{info.publicStatus ? '公共' : '私有'}</Fact>
            )}
            <Fact label="检测时间">{info?.checkedAt || '尚未探测'}</Fact>
          </dl>

          {error && (
            <div className="bucket-access-error">
              <Text type="danger" strong>
                最近一次探测失败
              </Text>
              <Text type="danger" size="small">
                {error}
              </Text>
            </div>
          )}

          {(support?.probe || cors) && (
            <Button icon={<RefreshCw size={14} />} loading={probeLoading} disabled={busy} onClick={onProbe}>
              {known ? '重新探测' : '探测权限'}
            </Button>
          )}
        </section>

        {cors && (
          <section className="bucket-access-section">
            <div className="bucket-access-section__head">
              <Text strong>浏览器直传 CORS</Text>
              <CorsStatus cors={cors} />
            </div>
            <dl className="bucket-access-facts">
              <Fact label="当前网页来源">{cors.origin}</Fact>
              <Fact label="允许方法">PUT</Fact>
              {cors.requestHeaders.length > 0 && <Fact label="允许请求头">{cors.requestHeaders.join('、')}</Fact>}
              {cors.exposeHeaders.length > 0 && <Fact label="暴露响应头">{cors.exposeHeaders.join('、')}</Fact>}
            </dl>
            {cors.result && (
              <Text type="secondary" size="small">
                {cors.result.message}
              </Text>
            )}
            {cors.probeFailed && (
              <Text type="warning" size="small">
                CORS 探测失败，请重试。
              </Text>
            )}
            <ActionRow
              title="允许当前站点直传"
              description={
                cors.serviceLevel
                  ? '规则应用于存储账号的 Blob 服务，影响其中所有容器。'
                  : '将当前站点的直传规则合并到 Bucket，保留已有规则。'
              }
              action={
                <Space className="bucket-access-action__buttons" spacing={8}>
                  <Button
                    size="small"
                    disabled={!canManage || busy || cors.result?.status === 'allowed'}
                    onClick={onConfigureCors}
                  >
                    配置 CORS
                  </Button>
                  <Button size="small" disabled={!canManage || busy} loading={editingCors} onClick={onEditCors}>
                    编辑来源域名
                  </Button>
                </Space>
              }
            />
          </section>
        )}

        <section className="bucket-access-section">
          <div className="bucket-access-section__head">
            <Text strong>修改云端权限</Text>
            <Tag size="small" color="red">
              立即生效
            </Tag>
          </div>
          <Text type="secondary" size="small" className="bucket-access-section__desc">
            这些操作直接影响 Bucket，不会随配置「取消」回滚。
          </Text>
          {reason && (
            <Text type="tertiary" size="small" className="bucket-access-disabled-reason">
              {reason}
            </Text>
          )}

          {visible && support && (
            <BucketAclEditor
              key={`${provider}:${info?.checkedAt}:${info?.bucketAcl}:${info?.azurePublicAccess}`}
              provider={provider}
              info={info}
              options={support.aclOptions}
              disabled={Boolean(reason) || busy}
              updating={updateLoading}
              onApply={onChangeAccess}
            />
          )}

          {support?.setBlockPublicAccess && info?.blockPublicAccess != null && (
            <ActionRow
              title={info?.blockPublicAccess ? '关闭 Bucket 级阻止公共访问' : '开启 Bucket 级阻止公共访问'}
              description={
                info?.blockPublicAccess
                  ? '关闭后，已存在的公共读对象或 Policy 可能立即暴露。'
                  : '开启后，云端会拦截所有公共读 ACL 与 Policy。'
              }
              action={
                info.blockPublicAccess && confirmUnblock ? (
                  <Space spacing={8} className="bucket-access-action__buttons">
                    <Button size="small" onClick={() => setConfirmUnblock(false)}>
                      取消
                    </Button>
                    <Button
                      size="small"
                      type="danger"
                      disabled={Boolean(reason) || busy}
                      onClick={() => {
                        setConfirmUnblock(false);
                        onChangeAccess({ blockPublicAccess: false });
                      }}
                    >
                      确认关闭
                    </Button>
                  </Space>
                ) : (
                  <Button
                    size="small"
                    type={info?.blockPublicAccess ? 'danger' : 'primary'}
                    disabled={Boolean(reason) || busy}
                    loading={updateLoading}
                    onClick={() => {
                      if (info.blockPublicAccess) setConfirmUnblock(true);
                      else onChangeAccess({ blockPublicAccess: true });
                    }}
                  >
                    {info?.blockPublicAccess ? '关闭阻止' : '开启阻止'}
                  </Button>
                )
              }
            />
          )}

          {!canManage && (
            <div className="bucket-access-lock">
              <Lock size={14} />
              <Text type="tertiary" size="small">
                当前账号没有修改云端权限的权限，以上操作不可用。
              </Text>
            </div>
          )}
          {canManage && (
            <div className="bucket-access-lock">
              <Globe size={14} />
              <Text type="tertiary" size="small">
                修改成功后会自动刷新状态；同 Bucket 的其他应用可能同时受影响。
              </Text>
            </div>
          )}
        </section>
      </div>
    </SideSheet>
  );
}
