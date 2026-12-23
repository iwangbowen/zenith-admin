import type { FileStorageConfigRow } from '../../db/schema';
import { HTTPException } from 'hono/http-exception';
import type { AzureContainerAccessLevel, FileBucketAcl, UpdateFileBucketAccess } from '@zenith/shared/platform';
import {
  createAzureBlobClient,
  createBosClient,
  createCosClient,
  createKodoUploader,
  createObsClient,
  createOssClient,
  createS3Client,
  createS3ControlClient,
  loadAzureArmStorage,
  loadAzureIdentity,
  loadQiniu,
  loadS3,
  loadS3Control,
  type ObsMultipartResult,
} from './clients';

// ─── Bucket / Container 级权限探测与设置 ─────────────────────────────────────

export interface FileBucketAccessInfo {
  bucketAcl: FileBucketAcl | null;
  azurePublicAccess?: AzureContainerAccessLevel;
  aclUnavailableReason?: string;
  blockPublicAccess: boolean | null;
  /** Bucket Policy 是否允许匿名公共访问；null = 未探测或 provider 未提供该状态 */
  policyPublic: boolean | null;
  /** provider 返回的综合公共访问状态；null = 未探测或 provider 未提供该接口 */
  publicStatus: boolean | null;
  /** 账号级阻止公共访问；null = 未探测或 provider 未提供该接口 */
  accountBlockPublicAccess: boolean | null;
  effectivePublic: boolean;
  checkedAt: Date;
}

const S3_ACL_UNSUPPORTED = '当前 S3 端点不支持 Bucket ACL。';

function s3AclUnavailableReason(config: FileStorageConfigRow) {
  if (config.s3Bucket?.endsWith('--x-s3')) return 'S3 目录桶不支持 Bucket ACL。';
  if (
    config.s3Endpoint &&
    URL.canParse(config.s3Endpoint) &&
    new URL(config.s3Endpoint).hostname.endsWith('.r2.cloudflarestorage.com')
  )
    return S3_ACL_UNSUPPORTED;
}

function isUnsupportedS3Acl(error: unknown): boolean {
  const detail = error as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
  return (
    detail?.$metadata?.httpStatusCode === 501 ||
    ['NotImplemented', 'MethodNotAllowed', 'UnsupportedOperation'].includes(detail?.name ?? '')
  );
}

function unavailableBucketAcl(reason: string): FileBucketAccessInfo {
  return {
    bucketAcl: null,
    blockPublicAccess: null,
    policyPublic: null,
    publicStatus: null,
    accountBlockPublicAccess: null,
    effectivePublic: false,
    checkedAt: new Date(),
    aclUnavailableReason: reason,
  };
}

function nestedBoolean(source: unknown, keys: string[]): boolean | null {
  if (!source || typeof source !== 'object') return null;
  const record = source as Record<string, unknown>;
  for (const key of keys) {
    const value = toBooleanOrNull(record[key]);
    if (value !== null) return value;
  }
  return null;
}

function jsonPolicyAllowsPublic(policy: unknown): boolean | null {
  if (!policy || typeof policy !== 'object') return null;
  const raw = (policy as { Statement?: unknown }).Statement ?? policy;
  const statements = Array.isArray(raw) ? raw : [raw];
  for (const statement of statements) {
    if (!statement || typeof statement !== 'object') continue;
    const value = statement as Record<string, unknown>;
    if (String(value.Effect ?? '').toLowerCase() !== 'allow') continue;
    const principal = value.Principal;
    const principalPublic =
      principal === '*' ||
      (Array.isArray(principal) && principal.includes('*')) ||
      (principal &&
        typeof principal === 'object' &&
        Object.values(principal as Record<string, unknown>).some(
          (entry) => Array.isArray(entry) && entry.includes('*'),
        ));
    if (!principalPublic) continue;
    const actions = Array.isArray(value.Action) ? value.Action : [value.Action];
    const canRead = actions.some((action) => {
      const text = String(action ?? '').toLowerCase();
      return text === '*' || text === 'cos:*' || text === 'getobject' || text.endsWith(':getobject');
    });
    if (!canRead) continue;
    // 任何 Condition 都可能限制匿名访问范围；无法仅凭策略断言完全公开。
    if (value.Condition && typeof value.Condition === 'object' && Object.keys(value.Condition).length > 0) return null;
    return true;
  }
  return false;
}

function publicAccessBlockEnabled(source: unknown): boolean | null {
  if (!source || typeof source !== 'object') return null;
  const record = source as Record<string, unknown>;
  const configuration = (record.PublicAccessBlockConfiguration ?? record) as Record<string, unknown>;
  const keys = ['BlockPublicAcls', 'IgnorePublicAcls', 'BlockPublicPolicy', 'RestrictPublicBuckets'];
  if (!keys.some((key) => key in configuration)) return null;
  return Boolean(
    configuration.BlockPublicAcls ||
    configuration.IgnorePublicAcls ||
    configuration.BlockPublicPolicy ||
    configuration.RestrictPublicBuckets,
  );
}

function normalizeBucketAcl(value: unknown): FileBucketAcl | null {
  return value === 'private' || value === 'public-read' || value === 'public-read-write' ? value : null;
}

function toBooleanOrNull(value: unknown): boolean | null {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return null;
}

/** 读取 Bucket / Container 的公共访问状态；不支持的 provider 抛业务错误。 */
export async function getBucketAccessInfo(config: FileStorageConfigRow): Promise<FileBucketAccessInfo> {
  if (config.provider === 'oss') {
    const client = createOssClient(config);
    const info = await client.getBucketInfo(config.ossBucket!);
    const bucket = (info as { bucket?: Record<string, unknown> }).bucket ?? (info as Record<string, unknown>);
    const acl = normalizeBucketAcl((bucket.AccessControlList as { Grant?: unknown } | undefined)?.Grant);
    const oss = client as unknown as {
      request(params: Record<string, unknown>): Promise<{ data?: Buffer | string }>;
      parseXML(value: Buffer | string): Promise<Record<string, unknown>>;
    };
    let accountBlockPublicAccess: boolean | null;
    try {
      const accountResult = await oss.request({
        method: 'GET',
        subres: 'publicAccessBlock',
        successStatuses: [200],
      });
      const accountParsed = accountResult.data ? await oss.parseXML(accountResult.data) : {};
      const accountPolicy = (accountParsed.PublicAccessBlockConfiguration ?? accountParsed) as Record<string, unknown>;
      accountBlockPublicAccess = toBooleanOrNull(accountPolicy?.BlockPublicAccess);
    } catch {
      accountBlockPublicAccess = null;
    }
    let blockPublicAccess: boolean | null;
    let policyPublic: boolean | null;
    try {
      const result = await oss.request({
        method: 'GET',
        bucket: config.ossBucket!,
        subres: 'publicAccessBlock',
        successStatuses: [200],
      });
      const parsed = result.data ? await oss.parseXML(result.data) : {};
      const policy = (parsed.PublicAccessBlockConfiguration ?? parsed) as Record<string, unknown>;
      blockPublicAccess = toBooleanOrNull(policy?.BlockPublicAccess);
    } catch (error) {
      if ((error as { code?: string }).code === 'NoSuchPublicAccessBlockConfiguration') blockPublicAccess = false;
      else throw error;
    }
    try {
      const policyResult = await oss.request({
        method: 'GET',
        bucket: config.ossBucket!,
        subres: 'policyStatus',
        successStatuses: [200],
      });
      const policyParsed = policyResult.data ? await oss.parseXML(policyResult.data) : {};
      const status = (policyParsed.PolicyStatus ?? policyParsed) as Record<string, unknown>;
      policyPublic = nestedBoolean(status, ['IsPublic']);
    } catch {
      policyPublic = null;
    }
    const aclPublic = acl === 'public-read' || acl === 'public-read-write';
    return {
      bucketAcl: acl,
      blockPublicAccess,
      policyPublic,
      publicStatus: null,
      accountBlockPublicAccess,
      effectivePublic:
        accountBlockPublicAccess !== true && (aclPublic || policyPublic === true) && blockPublicAccess === false,
      checkedAt: new Date(),
    };
  }
  if (config.provider === 's3') {
    const unavailable = s3AclUnavailableReason(config);
    if (unavailable) return unavailableBucketAcl(unavailable);
    const client = createS3Client(config);
    const s3 = loadS3();
    const bucket = { Bucket: config.s3Bucket! };
    const aclResult = await client.send(new s3.GetBucketAclCommand(bucket)).catch((error: unknown) => {
      if (isUnsupportedS3Acl(error)) return null;
      throw error;
    });
    if (!aclResult) return unavailableBucketAcl(S3_ACL_UNSUPPORTED);
    const ownership = await client.send(new s3.GetBucketOwnershipControlsCommand(bucket)).catch(() => null);
    const aclUnavailableReason = ownership?.OwnershipControls?.Rules?.some(
      ({ ObjectOwnership }) => ObjectOwnership === 'BucketOwnerEnforced',
    )
      ? '此 Bucket 启用了 Bucket owner enforced，无法修改 ACL。'
      : undefined;
    const grants = aclResult.Grants ?? [];
    const publicGrants = grants.filter((grant) => String(grant.Grantee?.URI ?? '').includes('AllUsers'));
    const publicRead = publicGrants.some((grant) => grant.Permission === 'READ' || grant.Permission === 'FULL_CONTROL');
    const publicWrite = publicGrants.some(
      (grant) => grant.Permission === 'WRITE' || grant.Permission === 'FULL_CONTROL',
    );
    const acl: FileBucketAcl | null =
      publicRead && publicWrite
        ? 'public-read-write'
        : publicRead
          ? 'public-read'
          : publicGrants.length > 0
            ? null
            : 'private';
    let blockPublicAccess: boolean | null;
    try {
      const pab = await client.send(new s3.GetPublicAccessBlockCommand({ Bucket: config.s3Bucket! }));
      const value = pab.PublicAccessBlockConfiguration;
      blockPublicAccess = Boolean(
        value?.BlockPublicAcls || value?.IgnorePublicAcls || value?.BlockPublicPolicy || value?.RestrictPublicBuckets,
      );
    } catch (err) {
      if ((err as { name?: string }).name === 'NoSuchPublicAccessBlockConfiguration') blockPublicAccess = false;
      else blockPublicAccess = null;
    }
    let policyPublic: boolean | null = null;
    try {
      const policy = await client.send(new s3.GetBucketPolicyStatusCommand({ Bucket: config.s3Bucket! }));
      policyPublic = policy.PolicyStatus?.IsPublic ?? null;
    } catch (err) {
      if ((err as { name?: string }).name !== 'NoSuchBucketPolicy') policyPublic = null;
    }
    let accountBlockPublicAccess: boolean | null = null;
    if (config.s3AccountId && !config.s3Endpoint) {
      try {
        const control = createS3ControlClient(config);
        const controlSdk = loadS3Control();
        const pab = await control.send(new controlSdk.GetPublicAccessBlockCommand({ AccountId: config.s3AccountId }));
        const value = pab.PublicAccessBlockConfiguration;
        accountBlockPublicAccess = Boolean(
          value?.BlockPublicAcls || value?.IgnorePublicAcls || value?.BlockPublicPolicy || value?.RestrictPublicBuckets,
        );
      } catch {
        accountBlockPublicAccess = null;
      }
    }
    return {
      bucketAcl: acl,
      aclUnavailableReason,
      blockPublicAccess,
      policyPublic,
      publicStatus: null,
      accountBlockPublicAccess,
      effectivePublic:
        accountBlockPublicAccess !== true && (publicRead || policyPublic === true) && blockPublicAccess === false,
      checkedAt: new Date(),
    };
  }
  if (config.provider === 'cos') {
    const cos = createCosClient(config);
    const result = await new Promise<{ ACL?: string }>((resolve, reject) => {
      cos.getBucketAcl({ Bucket: config.cosBucket!, Region: config.cosRegion! }, (err, data) => {
        if (err) reject(err instanceof Error ? err : new Error(String(err)));
        else resolve(data as { ACL?: string });
      });
    });
    const acl = normalizeBucketAcl(result.ACL);
    let policyPublic: boolean | null;
    try {
      const policy = await new Promise<{ Policy?: unknown }>((resolve, reject) => {
        cos.getBucketPolicy({ Bucket: config.cosBucket!, Region: config.cosRegion! }, (err, data) => {
          if (err) reject(err instanceof Error ? err : new Error(String(err)));
          else resolve(data as { Policy?: unknown });
        });
      });
      policyPublic = jsonPolicyAllowsPublic(policy.Policy);
    } catch (error) {
      const code = String((error as { code?: unknown }).code ?? '');
      policyPublic = code.includes('NoSuch') ? false : null;
    }
    const aclPublic = acl === 'public-read' || acl === 'public-read-write';
    return {
      bucketAcl: acl,
      blockPublicAccess: null,
      policyPublic,
      publicStatus: null,
      accountBlockPublicAccess: null,
      effectivePublic: aclPublic || policyPublic === true,
      checkedAt: new Date(),
    };
  }
  if (config.provider === 'bos') {
    const bos = createBosClient(config) as unknown as {
      getBucketAcl(
        bucket: string,
      ): Promise<{ body?: { accessControlList?: Array<{ grantee?: Array<{ id?: string }>; permission?: string[] }> } }>;
    };
    const result = await bos.getBucketAcl(config.bosBucket!);
    const entries = result.body?.accessControlList ?? [];
    const publicGrants = entries.filter((entry) => entry.grantee?.some((g) => g.id === 'AllUsers'));
    const publicRead = publicGrants.some((entry) =>
      entry.permission?.some((permission) => permission === 'READ' || permission === 'FULL_CONTROL'),
    );
    const publicWrite = publicGrants.some((entry) =>
      entry.permission?.some((permission) => permission === 'WRITE' || permission === 'FULL_CONTROL'),
    );
    const acl: FileBucketAcl | null =
      publicRead && publicWrite
        ? 'public-read-write'
        : publicRead
          ? 'public-read'
          : publicGrants.length > 0
            ? null
            : 'private';
    let policyPublic: boolean | null;
    try {
      const client = createBosClient(config) as unknown as {
        sendRequest(
          method: string,
          params: { bucketName: string; params: Record<string, string> },
        ): Promise<{ body?: unknown }>;
      };
      const result = await client.sendRequest('GET', { bucketName: config.bosBucket!, params: { policy: '' } });
      const raw = result.body;
      const policy =
        typeof raw === 'string' ? JSON.parse(raw) : ((raw as { policy?: unknown } | undefined)?.policy ?? raw);
      policyPublic = jsonPolicyAllowsPublic(policy);
    } catch (error) {
      const code = String((error as { code?: unknown }).code ?? '');
      policyPublic = code.includes('NoSuch') ? false : null;
    }
    return {
      bucketAcl: acl,
      blockPublicAccess: null,
      policyPublic,
      publicStatus: null,
      accountBlockPublicAccess: null,
      effectivePublic: publicRead || policyPublic === true,
      checkedAt: new Date(),
    };
  }
  if (config.provider === 'kodo') {
    const { mac, conf } = createKodoUploader(config);
    const bucketManager = new (loadQiniu().rs.BucketManager)(mac, conf);
    const result = await bucketManager.getBucketInfo(config.kodoBucket!);
    const data = (
      result as unknown as {
        data?: { private?: number | string; anti_leech_mode?: number | string; token_anti_leech?: number | string };
      }
    ).data;
    const accessMode = Number(data?.private);
    const antiLeech = Number(data?.anti_leech_mode) > 0 || Number(data?.token_anti_leech) > 0;
    const acl: FileBucketAcl | null = accessMode === 1 ? 'private' : accessMode === 0 ? 'public-read' : null;
    const publicStatus = accessMode === 0 && !antiLeech;
    return {
      bucketAcl: acl,
      blockPublicAccess: null,
      policyPublic: null,
      publicStatus,
      accountBlockPublicAccess: null,
      effectivePublic: publicStatus,
      checkedAt: new Date(),
    };
  }
  if (config.provider === 'azure') {
    const properties = await createAzureBlobClient(config).getProperties();
    const access = properties.blobPublicAccess;
    const publicAccess = access === 'container' || access === 'blob';
    const acl: FileBucketAcl = publicAccess ? 'public-read' : 'private';
    let accountBlockPublicAccess: boolean | null = null;
    if (
      config.azureTenantId &&
      config.azureClientId &&
      config.azureClientSecret &&
      config.azureSubscriptionId &&
      config.azureResourceGroup &&
      config.azureAccountName
    ) {
      try {
        const { ClientSecretCredential } = loadAzureIdentity();
        const { StorageManagementClient } = loadAzureArmStorage();
        const cloudSetting =
          config.azureCloud === 'china'
            ? 'AZURE_CHINA_CLOUD'
            : config.azureCloud === 'us-government'
              ? 'AZURE_US_GOVERNMENT'
              : 'AZURE_PUBLIC_CLOUD';
        const authorityHost =
          config.azureCloud === 'china'
            ? 'https://login.chinacloudapi.cn'
            : config.azureCloud === 'us-government'
              ? 'https://login.microsoftonline.us'
              : 'https://login.microsoftonline.com';
        const credential = new ClientSecretCredential(
          config.azureTenantId,
          config.azureClientId,
          config.azureClientSecret,
          { authorityHost },
        );
        const management = new StorageManagementClient(credential, config.azureSubscriptionId, {
          cloudSetting: cloudSetting as never,
        });
        const account = await management.storageAccounts.getProperties(
          config.azureResourceGroup,
          config.azureAccountName,
        );
        accountBlockPublicAccess =
          account.allowBlobPublicAccess === false ? true : account.allowBlobPublicAccess === true ? false : null;
      } catch {
        accountBlockPublicAccess = null;
      }
    }
    return {
      bucketAcl: acl,
      azurePublicAccess: access ?? 'private',
      blockPublicAccess: null,
      policyPublic: null,
      publicStatus: null,
      accountBlockPublicAccess,
      effectivePublic: accountBlockPublicAccess !== true && publicAccess,
      checkedAt: new Date(),
    };
  }
  if (config.provider === 'obs') {
    type ObsAcl = {
      Grants?: Array<{ Grantee?: { URI?: string }; Permission?: string }>;
      GrantsV2?: ObsAcl['Grants'];
      AccessControlList?: { Grants?: ObsAcl['Grants'] };
    };
    const obs = createObsClient(config) as unknown as Record<string, unknown> & {
      getBucketAcl(
        params: Record<string, unknown>,
        cb: (err: unknown, result: ObsMultipartResult<ObsAcl>) => void,
      ): void;
    };
    const result = await new Promise<ObsAcl>((resolve, reject) => {
      obs.getBucketAcl({ Bucket: config.obsBucket! }, (err, data) => {
        if (err) reject(err instanceof Error ? err : new Error(String(err)));
        else if ((data.CommonMsg?.Status ?? 0) >= 300)
          reject(new Error(`OBS 读取 Bucket ACL 失败（${data.CommonMsg?.Code ?? data.CommonMsg?.Status}）`));
        else resolve(data.InterfaceResult ?? {});
      });
    });
    const grants = result.Grants?.length ? result.Grants : (result.GrantsV2 ?? result.AccessControlList?.Grants ?? []);
    const publicGrants = grants.filter((grant) => grant.Grantee?.URI?.includes('AllUsers'));
    const publicRead = publicGrants.some((grant) => grant.Permission === 'READ' || grant.Permission === 'FULL_CONTROL');
    const publicWrite = publicGrants.some(
      (grant) => grant.Permission === 'WRITE' || grant.Permission === 'FULL_CONTROL',
    );
    const acl: FileBucketAcl | null =
      publicRead && publicWrite
        ? 'public-read-write'
        : publicRead
          ? 'public-read'
          : publicGrants.length > 0
            ? null
            : 'private';

    const optional = async (method: string): Promise<Record<string, unknown> | null> => {
      const fn = obs[method];
      if (typeof fn !== 'function') return null;
      return new Promise((resolve) => {
        (
          fn as (
            params: Record<string, unknown>,
            cb: (err: unknown, data?: { InterfaceResult?: Record<string, unknown> }) => void,
          ) => void
        ).call(obs, { Bucket: config.obsBucket! }, (err, data) => {
          if (err) resolve(null);
          else resolve(data?.InterfaceResult ?? null);
        });
      });
    };
    const bpa = await optional('getBucketPublicAccessBlock');
    const policy = await optional('getBucketPolicyPublicStatus');
    const status = await optional('getBucketPublicStatus');
    const blockPublicAccess = publicAccessBlockEnabled(bpa);
    const policyPublic =
      nestedBoolean(policy, ['IsPublic']) ??
      nestedBoolean(policy?.PolicyStatus as Record<string, unknown> | undefined, ['IsPublic']);
    const publicStatus =
      nestedBoolean(status, ['IsPublic']) ??
      nestedBoolean(status?.BucketStatus as Record<string, unknown> | undefined, ['IsPublic']);
    return {
      bucketAcl: acl,
      blockPublicAccess,
      policyPublic,
      publicStatus,
      accountBlockPublicAccess: null,
      effectivePublic: publicStatus ?? ((publicRead || policyPublic === true) && blockPublicAccess === false),
      checkedAt: new Date(),
    };
  }
  throw new HTTPException(400, { message: `当前存储类型不支持 Bucket 权限探测：${config.provider}` });
}

/** 修改 Bucket / Container 的 ACL 或阻止公共访问开关；调用方负责权限与审计。 */
export async function setBucketAccessInfo(
  config: FileStorageConfigRow,
  input: UpdateFileBucketAccess,
): Promise<FileBucketAccessInfo> {
  if (config.provider === 'oss') {
    const client = createOssClient(config);
    const wantsPublicAcl = input.acl === 'public-read' || input.acl === 'public-read-write';
    // OSS 在开启阻止公共访问时会直接拒绝公共 ACL；先给出明确提示，避免把 SDK 原始错误抛给用户。
    if (wantsPublicAcl) {
      const current = await getBucketAccessInfo(config);
      if (current.accountBlockPublicAccess === true) {
        throw new HTTPException(400, {
          message: '账号级阻止公共访问已开启，无法设置公共 ACL；请在阿里云控制台关闭账号级阻止公共访问',
        });
      }
      if (input.blockPublicAccess !== false && current.blockPublicAccess === true) {
        throw new HTTPException(400, { message: '请先关闭阿里云 OSS Bucket 的阻止公共访问，再设置公共 ACL' });
      }
    }
    const setBlockPublicAccess = async (enabled: boolean) => {
      const xml = `<?xml version="1.0" encoding="UTF-8"?><PublicAccessBlockConfiguration><BlockPublicAccess>${enabled}</BlockPublicAccess></PublicAccessBlockConfiguration>`;
      await (client as unknown as { request(params: Record<string, unknown>): Promise<unknown> }).request({
        method: 'PUT',
        bucket: config.ossBucket!,
        subres: 'publicAccessBlock',
        headers: { 'Content-Type': 'application/xml' },
        content: xml,
        successStatuses: [200],
      });
    };
    if (input.blockPublicAccess === false) await setBlockPublicAccess(false);
    if (input.acl) await client.putBucketACL(config.ossBucket!, input.acl);
    if (input.blockPublicAccess === true) await setBlockPublicAccess(true);
    return getBucketAccessInfo(config);
  }
  if (config.provider === 's3') {
    const unavailable = input.acl && s3AclUnavailableReason(config);
    if (unavailable) throw new HTTPException(400, { message: unavailable });
    const client = createS3Client(config);
    const s3 = loadS3();
    if (input.acl && input.acl !== 'private') {
      const current = await getBucketAccessInfo(config);
      if (current.aclUnavailableReason) throw new HTTPException(400, { message: current.aclUnavailableReason });
      if (
        current.accountBlockPublicAccess === true ||
        (input.blockPublicAccess !== false && current.blockPublicAccess === true)
      ) {
        throw new HTTPException(400, { message: 'S3 已开启阻止公共访问，无法设置公共 ACL。' });
      }
    }
    const setPublicAccessBlock = (enabled: boolean) =>
      client.send(
        new s3.PutPublicAccessBlockCommand({
          Bucket: config.s3Bucket!,
          PublicAccessBlockConfiguration: {
            BlockPublicAcls: enabled,
            IgnorePublicAcls: enabled,
            BlockPublicPolicy: enabled,
            RestrictPublicBuckets: enabled,
          },
        }),
      );
    if (input.blockPublicAccess === false) await setPublicAccessBlock(false);
    if (input.acl) {
      await client
        .send(new s3.PutBucketAclCommand({ Bucket: config.s3Bucket!, ACL: input.acl }))
        .catch((error: unknown) => {
          if (
            isUnsupportedS3Acl(error) ||
            (error as { name?: string } | null)?.name === 'AccessControlListNotSupported'
          ) {
            throw new HTTPException(400, { message: '此 S3 Bucket 不允许修改 ACL，请检查对象所有权设置或端点能力。' });
          }
          throw error;
        });
    }
    if (input.blockPublicAccess === true) await setPublicAccessBlock(true);
    return getBucketAccessInfo(config);
  }
  if (config.provider === 'cos') {
    if (!input.acl) throw new HTTPException(400, { message: 'COS 仅支持修改 Bucket ACL' });
    const cos = createCosClient(config);
    await new Promise<void>((resolve, reject) => {
      cos.putBucketAcl({ Bucket: config.cosBucket!, Region: config.cosRegion!, ACL: input.acl }, (err) => {
        if (err) reject(err instanceof Error ? err : new Error(String(err)));
        else resolve();
      });
    });
    return getBucketAccessInfo(config);
  }
  if (config.provider === 'bos') {
    if (!input.acl) throw new HTTPException(400, { message: 'BOS 仅支持修改 Bucket ACL' });
    const bos = createBosClient(config) as unknown as { putBucketAcl(bucket: string, acl: string): Promise<unknown> };
    await bos.putBucketAcl(config.bosBucket!, input.acl);
    return getBucketAccessInfo(config);
  }
  if (config.provider === 'kodo') {
    if (!input.acl) throw new HTTPException(400, { message: '七牛云仅支持修改 Bucket 访问模式' });
    if (input.acl === 'public-read-write') throw new HTTPException(400, { message: '七牛云不支持 Bucket 公共写' });
    const { mac, conf } = createKodoUploader(config);
    const bucketManager = new (loadQiniu().rs.BucketManager)(mac, conf);
    const result = await bucketManager.putBucketAccessMode(config.kodoBucket!, {
      private: input.acl === 'private' ? 1 : 0,
    });
    if (!result.ok()) throw new Error('七牛云修改空间访问模式失败');
    return getBucketAccessInfo(config);
  }
  if (config.provider === 'azure') {
    if (!input.acl && !input.azurePublicAccess)
      throw new HTTPException(400, { message: 'Azure 仅支持修改 Container 访问级别' });
    if (input.acl === 'public-read-write')
      throw new HTTPException(400, { message: 'Azure Blob 不支持 Container 公共写' });
    const access = input.azurePublicAccess ?? (input.acl === 'private' ? 'private' : 'blob');
    const client = createAzureBlobClient(config);
    const { signedIdentifiers } = await client.getAccessPolicy();
    await client.setAccessPolicy(access === 'private' ? undefined : access, signedIdentifiers);
    return getBucketAccessInfo(config);
  }
  if (config.provider === 'obs') {
    if (!input.acl && input.blockPublicAccess === undefined) {
      throw new HTTPException(400, { message: 'OBS 需要提供 Bucket ACL 或阻止公共访问设置' });
    }
    const obs = createObsClient(config) as unknown as Record<string, unknown> & {
      setBucketAcl(
        params: Record<string, unknown>,
        cb: (err: unknown, result: ObsMultipartResult<unknown>) => void,
      ): void;
    };
    const setBlockPublicAccess = async (enabled: boolean) => {
      // 关闭 BPA 使用 DeleteBucketPublicAccessBlock；Put 全 false 在 OBS 上可能被视为空配置。
      const method = enabled ? 'putBucketPublicAccessBlock' : 'deleteBucketPublicAccessBlock';
      const fn = obs[method];
      if (typeof fn !== 'function') throw new HTTPException(400, { message: '当前 OBS SDK 不支持阻止公共访问设置' });
      await new Promise<void>((resolve, reject) => {
        (fn as (params: Record<string, unknown>, cb: (err: unknown) => void) => void).call(
          obs,
          {
            Bucket: config.obsBucket!,
            ...(enabled
              ? {
                  BlockPublicAcls: true,
                  IgnorePublicAcls: true,
                  BlockPublicPolicy: true,
                  RestrictPublicBuckets: true,
                }
              : {}),
          },
          (err) => {
            if (err) reject(err instanceof Error ? err : new Error(String(err)));
            else resolve();
          },
        );
      });
    };
    if (input.blockPublicAccess === false) await setBlockPublicAccess(false);
    if (input.acl) {
      if (input.blockPublicAccess !== false && (input.acl === 'public-read' || input.acl === 'public-read-write')) {
        const current = await getBucketAccessInfo(config);
        if (current.blockPublicAccess === true) {
          throw new HTTPException(400, { message: '请先关闭 OBS Bucket 的阻止公共访问，再设置公共 ACL' });
        }
      }
      await new Promise<void>((resolve, reject) => {
        obs.setBucketAcl({ Bucket: config.obsBucket!, ACL: input.acl }, (err, result) => {
          if (err) reject(err instanceof Error ? err : new Error(String(err)));
          else if ((result?.CommonMsg?.Status ?? 0) >= 300)
            reject(new Error(`OBS 修改 Bucket ACL 失败（${result.CommonMsg?.Code ?? result.CommonMsg?.Status}）`));
          else resolve();
        });
      });
    }
    if (input.blockPublicAccess === true) await setBlockPublicAccess(true);
    return getBucketAccessInfo(config);
  }
  throw new HTTPException(400, { message: `当前存储类型不支持 Bucket 权限设置：${config.provider}` });
}
