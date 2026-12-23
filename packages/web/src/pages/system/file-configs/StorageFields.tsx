/* oxlint-disable react/only-export-components -- 表单字段组件与策略助手/常量同文件（无缓存副作用），与 table-columns 同例 */
import { Button, Form, Select, Space, Typography, useFormState } from '@douyinfe/semi-ui';
import {
  parseUploadCorsTarget,
  sameUploadCorsTarget,
  FILE_ACCESS_STRATEGY_LABELS,
  FILE_ACCESS_STRATEGY_OPTIONS,
  FILE_BUCKET_ACCESS_SUPPORT,
  FILE_DIRECT_UPLOAD_SUPPORT,
  FILE_OBJECT_ACL_SUPPORT,
  FILE_UPLOAD_MODE_OPTIONS,
  type FileAccessStrategy,
  type FileBucketAcl,
  type FileObjectAcl,
  type FileStorageProvider,
} from '@zenith/shared/platform';
import type { useProbeUploadCors } from '@/hooks/queries/file-storage-configs';
import type { FileStorageConfigFormValues } from './storage-config-payload';

const { Text } = Typography;

export function uploadCorsProbeInput(values: object, provider: FileStorageProvider) {
  const storage = parseUploadCorsTarget({ ...values, provider });
  return storage.success ? { storage: storage.data, origin: window.location.origin } : null;
}

export function UploadModeField({
  provider,
  corsProbe,
}: Readonly<{
  provider: FileStorageProvider;
  corsProbe: ReturnType<typeof useProbeUploadCors>;
}>) {
  const { values = {} } = useFormState<FileStorageConfigFormValues>();
  const supportsDirect = Boolean(FILE_DIRECT_UPLOAD_SUPPORT[provider]);
  const input = uploadCorsProbeInput(values, provider);
  const checked = corsProbe.variables?.body;
  const matches = input && checked && sameUploadCorsTarget(input.storage, checked.storage);
  const result = matches ? corsProbe.data : undefined;
  const runProbe = () => {
    if (input) corsProbe.mutate({ body: input });
  };
  const showCors = supportsDirect && values.uploadMode === 'browser-direct';
  return (
    <Form.Select
      field="uploadMode"
      label="上传方式"
      style={{ width: '100%' }}
      disabled={!supportsDirect}
      onChange={(value) => {
        if (supportsDirect && value === 'browser-direct') runProbe();
      }}
      extraText={
        showCors ? (
          <>
            <Space spacing={8} wrap>
              <Button size="small" loading={corsProbe.isPending} disabled={!input} onClick={runProbe}>
                检测直传 CORS
              </Button>
              {result && <Text type={result.status === 'allowed' ? 'success' : 'warning'}>{result.message}</Text>}
              {matches && corsProbe.isError && <Text type="warning">CORS 探测失败，请重试。</Text>}
            </Space>
            {result?.status !== 'allowed' && <div>在「管理权限」中为当前网页配置 CORS，或切换为服务端中转。</div>}
          </>
        ) : supportsDirect ? (
          '浏览器直传使用预签名地址将分片上传到云存储，由服务端完成校验。'
        ) : (
          '当前存储类型仅支持服务端中转。'
        )
      }
    >
      {FILE_UPLOAD_MODE_OPTIONS.map((opt) => (
        <Select.Option key={opt.value} value={opt.value}>
          {opt.label}
        </Select.Option>
      ))}
    </Form.Select>
  );
}

/** 支持对象级读写权限（canned ACL）的 provider */
export const OBJECT_ACL_PROVIDERS = Object.keys(FILE_OBJECT_ACL_SUPPORT) as FileStorageProvider[];

export const ACCESS_STRATEGY_HINTS: Record<FileAccessStrategy, string> = {
  proxy: '所有下载都经过服务端，适合私有文件；上传始终经服务端或直传通道，本项只影响下载地址。',
  presigned: '按需签发限时云直链，适合私有文件；本地磁盘 / SFTP 不支持。',
  'public-object': '按对象的公共读或公共读写权限生成直链，要求云端允许公共访问。',
  'public-bucket': '对象继承 Bucket 权限。保存时探测 Bucket 是否允许公开读取。',
  'public-domain': '通过 CDN / 自定义域名提供永久直链，Bucket 可保持私有；需要在下方填写访问域名。',
};

export function accessStrategiesFor(provider: FileStorageProvider): FileAccessStrategy[] {
  return FILE_ACCESS_STRATEGY_OPTIONS.map((option) => option.value).filter((strategy) => {
    if (strategy === 'proxy' || strategy === 'public-domain') return true;
    if (strategy === 'presigned') return provider !== 'local' && provider !== 'sftp';
    if (strategy === 'public-object') return Boolean(FILE_OBJECT_ACL_SUPPORT[provider]);
    return Boolean(FILE_BUCKET_ACCESS_SUPPORT[provider]?.probe);
  });
}

export function publicDownloadStrategyFor(acl: FileObjectAcl): 'public-bucket' | 'public-object' | undefined {
  if (acl === 'default') return 'public-bucket';
  if (acl === 'public-read' || acl === 'public-read-write') return 'public-object';
}

export function DownloadStrategyField({ provider }: Readonly<{ provider: FileStorageProvider }>) {
  const { values = {} } = useFormState<FileStorageConfigFormValues>();
  const acl = values.objectAcl ?? 'default';
  const strategy = values.accessStrategy ?? 'proxy';
  const publicStrategy = publicDownloadStrategyFor(acl);
  const hint =
    strategy === 'public-object' && publicStrategy === 'public-bucket'
      ? `当前读写权限为「继承 Bucket」。请改选「${FILE_ACCESS_STRATEGY_LABELS['public-bucket']}」。`
      : ACCESS_STRATEGY_HINTS[strategy];

  return (
    <Form.Select field="accessStrategy" label="下载方式" style={{ width: '100%' }} extraText={hint}>
      {accessStrategiesFor(provider).map((option) => (
        <Select.Option
          key={option}
          value={option}
          disabled={(option === 'public-object' || option === 'public-bucket') && option !== publicStrategy}
        >
          {FILE_ACCESS_STRATEGY_LABELS[option]}
        </Select.Option>
      ))}
    </Form.Select>
  );
}

export function resolveEffectivePublic(
  provider: FileStorageProvider,
  bucketAcl: FileBucketAcl | null | undefined,
  blockPublicAccess: boolean | null | undefined,
  policyPublic: boolean | null | undefined,
  publicStatus: boolean | null | undefined,
  accountBlockPublicAccess: boolean | null | undefined,
): boolean {
  if (accountBlockPublicAccess === true) return false;
  if (publicStatus !== null && publicStatus !== undefined) return publicStatus;
  const aclPublic = bucketAcl === 'public-read' || bucketAcl === 'public-read-write';
  if (provider === 'oss' || provider === 's3' || provider === 'obs') {
    return (aclPublic || policyPublic === true) && blockPublicAccess === false;
  }
  return aclPublic || policyPublic === true;
}
