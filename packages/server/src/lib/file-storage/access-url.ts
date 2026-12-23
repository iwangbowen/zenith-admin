import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { FileStorageConfigRow } from '../../db/schema';
import { trimTrailingSlash } from '@zenith/shared/core';
import { HTTPException } from 'hono/http-exception';
import logger from '../logger';
import {
  createAzureBlobClient,
  createBosClient,
  createCosClient,
  createKodoUploader,
  createObsClient,
  createOssClient,
  createS3Client,
  loadAzureBlob,
  loadQiniu,
  loadS3,
  loadS3Presigner,
  makeAzureBlockId,
  resolveLocalRoot,
  sftpOperation,
  type BosStreamClient,
  type ObsClientType,
} from './clients';
import { createKodoDirectPartTarget } from './multipart';

const require = createRequire(import.meta.url);

export function buildManagedFileProxyUrl(fileId: string, download = false) {
  return `/api/files/${fileId}/content${download ? '?download=true' : ''}`;
}

// ─── 直链解析（public / presigned / proxy 三级策略）──────────────────────────

export interface FileAccessUrlResult {
  url: string;
  strategy: 'proxy' | 'public' | 'presigned';
  expiresAt: Date | null;
}

/** 文件记录中直链解析所需的最小字段集 */
interface FileUrlSource {
  id: string;
  provider: FileStorageConfigRow['provider'];
  objectKey: string;
  bucketName?: string | null;
  objectAcl?: 'default' | 'private' | 'public-read' | 'public-read-write' | null;
  /** 上传时快照：该对象当时是否可公共读取 */
  publicAccess?: boolean | null;
  /** 受控文件不允许生成公开直链；调用方必须走归属模块鉴权接口 */
  visibility?: 'public' | 'restricted' | null;
}

function encodeObjectKey(objectKey: string) {
  return objectKey.split('/').map(encodeURIComponent).join('/');
}

/** 拆出 endpoint 的协议与主机；无协议时默认 https */
function splitEndpoint(endpoint: string): { scheme: string; host: string } {
  const matched = /^(https?):\/\//.exec(endpoint);
  if (matched) return { scheme: matched[1], host: trimTrailingSlash(endpoint.slice(matched[0].length)) };
  return { scheme: 'https', host: trimTrailingSlash(endpoint) };
}

/**
 * 公开直链可用性：按配置声明的公共性来源判断，而不是只看对象 ACL。
 * - public-object：对象 ACL 为公共读；
 * - public-bucket：上传时快照确认 Bucket 公共读；
 * - public-domain：自定义域名 / CDN（或 Kodo/SFTP 自带的访问域名）。
 */
function bucketPublicBlockAllows(config: FileStorageConfigRow): boolean {
  if (config.bucketAccountBlockPublicAccess === true) return false;
  if (config.bucketPublicStatus === true) return true;
  if (config.provider === 'oss' || config.provider === 's3' || config.provider === 'obs') {
    return config.bucketBlockPublicAccess === false;
  }
  return config.bucketBlockPublicAccess !== true;
}

export function isPublicAccessAllowed(file: FileUrlSource, config: FileStorageConfigRow): boolean {
  if (file.visibility === 'restricted') return false;
  switch (config.accessStrategy) {
    case 'public-object':
      return (
        (file.objectAcl === 'public-read' || file.objectAcl === 'public-read-write') &&
        file.publicAccess === true &&
        bucketPublicBlockAllows(config)
      );
    case 'public-bucket':
      return (
        file.publicAccess === true &&
        (config.bucketAcl === 'public-read' || config.bucketAcl === 'public-read-write') &&
        bucketPublicBlockAllows(config)
      );
    case 'public-domain':
      return (
        Boolean(config.publicBaseUrl?.trim()) ||
        (config.provider === 'kodo' && Boolean(config.kodoEndpoint)) ||
        (config.provider === 'sftp' && Boolean(config.sftpBaseUrl))
      );
    default:
      return false;
  }
}

/**
 * 上传 / 初始化会话时计算公共可读快照。
 * public-bucket 依赖最近一次 Bucket 探测结果；未探测或探测结果不是公共读时返回 false。
 */
export function resolvePublicAccess(
  config: FileStorageConfigRow,
  objectAcl: 'default' | 'private' | 'public-read' | 'public-read-write' | null,
): boolean {
  switch (config.accessStrategy) {
    case 'public-object':
      return (objectAcl === 'public-read' || objectAcl === 'public-read-write') && bucketPublicBlockAllows(config);
    case 'public-bucket':
      return (
        (config.bucketAcl === 'public-read' || config.bucketAcl === 'public-read-write') &&
        bucketPublicBlockAllows(config)
      );
    case 'public-domain':
      return (
        Boolean(config.publicBaseUrl?.trim()) ||
        (config.provider === 'kodo' && Boolean(config.kodoEndpoint)) ||
        (config.provider === 'sftp' && Boolean(config.sftpBaseUrl))
      );
    default:
      return false;
  }
}

/**
 * 浏览器直传目标：预签名 PUT URL + 必要请求头。
 * 公共对象 ACL 不放进签名头，完成上传后由服务端单独设置，避免不同 provider 的签名差异。
 */
export interface DirectUploadTarget {
  url: string;
  method: 'PUT';
  headers?: Record<string, string>;
  partTag?: string;
  expiresAt: Date;
}

/** 为指定云端 multipart 分片签发短期地址。 */
export async function createDirectPartTarget(
  config: FileStorageConfigRow,
  objectKey: string,
  uploadId: string,
  partNumber: number,
  expirySeconds: number,
): Promise<DirectUploadTarget> {
  const expiresAt = new Date(Date.now() + expirySeconds * 1000);
  const query = { uploadId, partNumber: String(partNumber) };
  switch (config.provider) {
    case 'kodo':
      return createKodoDirectPartTarget(config, objectKey, uploadId, partNumber, expirySeconds);
    case 'oss': {
      const url = createOssClient(config).signatureUrl(objectKey, {
        method: 'PUT',
        expires: expirySeconds,
        subResource: query,
      });
      return { url, method: 'PUT', expiresAt };
    }
    case 's3': {
      const { UploadPartCommand } = loadS3();
      const url = await loadS3Presigner().getSignedUrl(
        createS3Client(config),
        new UploadPartCommand({
          Bucket: config.s3Bucket!,
          Key: objectKey,
          UploadId: uploadId,
          PartNumber: partNumber,
        }),
        { expiresIn: expirySeconds },
      );
      return { url, method: 'PUT', expiresAt };
    }
    case 'cos': {
      const cos = createCosClient(config);
      const url = await new Promise<string>((resolve, reject) => {
        cos.getObjectUrl(
          {
            Bucket: config.cosBucket!,
            Region: config.cosRegion!,
            Key: objectKey,
            Sign: false,
            Method: 'PUT',
            Query: query,
          },
          (err, data) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve(data.Url)),
        );
      });
      const auth = cos.getAuth({
        Bucket: config.cosBucket!,
        Region: config.cosRegion!,
        Key: objectKey,
        Method: 'PUT',
        Expires: expirySeconds,
        Query: query,
      });
      const signedUrl = new URL(url);
      for (const [key, value] of new URLSearchParams(auth)) signedUrl.searchParams.set(key, value);
      return { url: signedUrl.toString(), method: 'PUT', expiresAt };
    }
    case 'obs': {
      const obs = createObsClient(config) as ObsClientType & {
        createSignedUrlSync(params: Record<string, unknown>): { SignedUrl: string };
      };
      const url = obs.createSignedUrlSync({
        Method: 'PUT',
        Bucket: config.obsBucket!,
        Key: objectKey,
        Expires: expirySeconds,
        QueryParams: query,
      }).SignedUrl;
      return { url, method: 'PUT', expiresAt };
    }
    case 'azure': {
      const blob = createAzureBlobClient(config).getBlockBlobClient(objectKey);
      const url = new URL(
        await blob.generateSasUrl({
          permissions: loadAzureBlob().BlobSASPermissions.parse('cw'),
          expiresOn: expiresAt,
        }),
      );
      url.searchParams.set('comp', 'block');
      url.searchParams.set('blockid', makeAzureBlockId(partNumber));
      return {
        url: url.toString(),
        method: 'PUT',
        headers: { 'x-ms-version': '2021-12-02' },
        partTag: makeAzureBlockId(partNumber),
        expiresAt,
      };
    }
    case 'bos': {
      const timestamp = Math.floor(Date.now() / 1000);
      const client = createBosClient(config) as unknown as {
        generatePresignedUrl(
          bucket: string,
          key: string,
          timestamp: number,
          expiry: number,
          headers: Record<string, string>,
          params: Record<string, string>,
          headersToSign: string[],
        ): string;
      };
      const url = new URL(
        client.generatePresignedUrl(config.bosBucket!, objectKey, timestamp, expirySeconds, {}, query, ['host']),
      );
      url.searchParams.delete('authorization');
      const signedParams = Object.fromEntries(url.searchParams.entries());
      const Auth = require('@baiducloud/sdk/src/auth') as new (
        ak: string,
        sk: string,
      ) => {
        generateAuthorization(
          method: string,
          resource: string,
          params: Record<string, string>,
          headers: Record<string, string>,
          timestamp: number,
          expiry: number,
        ): string;
      };
      const auth = new Auth(config.bosAccessKeyId!, config.bosSecretAccessKey!);
      const signature = auth.generateAuthorization(
        'PUT',
        url.pathname,
        signedParams,
        { Host: url.host },
        timestamp,
        expirySeconds,
      );
      url.searchParams.set('authorization', signature);
      return { url: url.toString(), method: 'PUT', expiresAt };
    }
    default:
      throw new HTTPException(400, { message: `当前存储类型不支持分片直传：${config.provider}` });
  }
}

export interface StoredObjectHead {
  size: number;
  mimeType: string | null;
  etag: string | null;
}

/** HEAD 直传完成后的对象，用于服务端校验大小/类型/ETag。 */
export async function headStoredObject(config: FileStorageConfigRow, objectKey: string): Promise<StoredObjectHead> {
  switch (config.provider) {
    case 'oss': {
      const client = createOssClient(config);
      const result = await client.head(objectKey);
      const headers = result.res.headers as Record<string, string | undefined>;
      return {
        size: Number(headers['content-length'] ?? 0),
        mimeType: headers['content-type'] ?? null,
        etag: headers.etag ?? null,
      };
    }
    case 's3': {
      const client = createS3Client(config);
      const { HeadObjectCommand } = loadS3();
      const result = await client.send(new HeadObjectCommand({ Bucket: config.s3Bucket!, Key: objectKey }));
      return {
        size: Number(result.ContentLength ?? 0),
        mimeType: result.ContentType ?? null,
        etag: result.ETag ?? null,
      };
    }
    case 'cos': {
      const cos = createCosClient(config);
      const result = await new Promise<{ headers?: Record<string, string> }>((resolve, reject) => {
        cos.headObject({ Bucket: config.cosBucket!, Region: config.cosRegion!, Key: objectKey }, (err, data) => {
          if (err) reject(err instanceof Error ? err : new Error(String(err)));
          else resolve(data as { headers?: Record<string, string> });
        });
      });
      const headers = result.headers ?? {};
      return {
        size: Number(headers['content-length'] ?? 0),
        mimeType: headers['content-type'] ?? null,
        etag: headers.etag ?? null,
      };
    }
    case 'obs': {
      const obs = createObsClient(config) as ObsClientType & {
        getObjectMetadata(
          params: Record<string, unknown>,
          cb: (
            err: unknown,
            result: { InterfaceResult?: { ContentLength?: number; ContentType?: string; ETag?: string } },
          ) => void,
        ): void;
      };
      const result = await new Promise<{ ContentLength?: number; ContentType?: string; ETag?: string }>(
        (resolve, reject) => {
          obs.getObjectMetadata({ Bucket: config.obsBucket!, Key: objectKey }, (err, data) => {
            if (err) reject(err instanceof Error ? err : new Error(String(err)));
            else resolve(data.InterfaceResult ?? {});
          });
        },
      );
      return {
        size: Number(result.ContentLength ?? 0),
        mimeType: result.ContentType ?? null,
        etag: result.ETag ?? null,
      };
    }
    case 'azure': {
      const containerClient = createAzureBlobClient(config);
      const properties = await containerClient.getBlockBlobClient(objectKey).getProperties();
      return {
        size: Number(properties.contentLength ?? 0),
        mimeType: properties.contentType ?? null,
        etag: properties.etag ?? null,
      };
    }
    case 'kodo': {
      const { mac, conf } = createKodoUploader(config);
      const manager = new (loadQiniu().rs.BucketManager)(mac, conf);
      const result = await manager.stat(config.kodoBucket!, objectKey);
      return {
        size: Number(result.data.fsize ?? 0),
        mimeType: result.data.mimeType ?? null,
        etag: result.data.hash ?? null,
      };
    }
    case 'bos': {
      const client = createBosClient(config) as unknown as {
        getObjectMetadata(bucket: string, key: string): Promise<{ http_headers?: Record<string, string> }>;
      };
      const result = await client.getObjectMetadata(config.bosBucket!, objectKey);
      const headers = result.http_headers ?? {};
      return {
        size: Number(headers['content-length'] ?? 0),
        mimeType: headers['content-type'] ?? null,
        etag: headers.etag ?? null,
      };
    }
    case 'local': {
      const filePath = path.join(resolveLocalRoot(config), ...objectKey.split('/'));
      const stat = await fs.stat(filePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') throw new HTTPException(404, { message: '对象不存在' });
        throw error;
      });
      return { size: stat.size, mimeType: null, etag: null };
    }
    case 'sftp': {
      const remotePath = [config.sftpRootPath?.replace(/\/+$/, ''), ...objectKey.split('/')].filter(Boolean).join('/');
      const stat = (await sftpOperation(config, (client) => client.stat(remotePath))) as { size?: number };
      return { size: Number(stat.size ?? 0), mimeType: null, etag: null };
    }
    default:
      throw new HTTPException(400, { message: `当前存储类型不支持对象读取：${config.provider}` });
  }
}

/** 完成直传后按配置设置对象 ACL（仅对象 ACL 策略需要）。 */
export async function applyObjectAcl(
  config: FileStorageConfigRow,
  objectKey: string,
  acl: 'private' | 'public-read' | 'public-read-write',
): Promise<void> {
  switch (config.provider) {
    case 'oss': {
      const client = createOssClient(config);
      await client.putACL(objectKey, acl as unknown as Parameters<typeof client.putACL>[1]);
      return;
    }
    case 's3': {
      const client = createS3Client(config);
      const { PutObjectAclCommand } = loadS3();
      await client.send(new PutObjectAclCommand({ Bucket: config.s3Bucket!, Key: objectKey, ACL: acl }));
      return;
    }
    case 'cos': {
      const cos = createCosClient(config);
      await new Promise<void>((resolve, reject) => {
        cos.putObjectAcl(
          { Bucket: config.cosBucket!, Region: config.cosRegion!, Key: objectKey, ACL: acl as never },
          (err) => {
            if (err) reject(err instanceof Error ? err : new Error(String(err)));
            else resolve();
          },
        );
      });
      return;
    }
    case 'obs': {
      const obs = createObsClient(config) as ObsClientType & {
        setObjectAcl(params: Record<string, unknown>, cb: (err: unknown) => void): void;
      };
      await new Promise<void>((resolve, reject) => {
        obs.setObjectAcl({ Bucket: config.obsBucket!, Key: objectKey, ACL: acl }, (err) => {
          if (err) reject(err instanceof Error ? err : new Error(String(err)));
          else resolve();
        });
      });
      return;
    }
    case 'bos': {
      const client = createBosClient(config) as unknown as {
        putObjectCannedAcl(bucket: string, key: string, acl: 'private' | 'public-read'): Promise<unknown>;
      };
      if (acl === 'public-read-write') throw new HTTPException(400, { message: 'BOS 不支持对象公共写 ACL' });
      await client.putObjectCannedAcl(config.bosBucket!, objectKey, acl);
      return;
    }
    default:
      throw new HTTPException(400, { message: `当前存储类型不支持对象 ACL：${config.provider}` });
  }
}
export function buildPublicObjectUrl(config: FileStorageConfigRow, objectKey: string): string | null {
  const key = encodeObjectKey(objectKey);
  if (config.publicBaseUrl) return `${trimTrailingSlash(config.publicBaseUrl)}/${key}`;
  switch (config.provider) {
    case 'oss': {
      if (!config.ossBucket || !config.ossEndpoint) return null;
      const { scheme, host } = splitEndpoint(config.ossEndpoint);
      return `${scheme}://${config.ossBucket}.${host}/${key}`;
    }
    case 's3': {
      if (!config.s3Bucket) return null;
      if (config.s3Endpoint) {
        const { scheme, host } = splitEndpoint(config.s3Endpoint);
        return config.s3ForcePathStyle
          ? `${scheme}://${host}/${config.s3Bucket}/${key}`
          : `${scheme}://${config.s3Bucket}.${host}/${key}`;
      }
      return config.s3Region ? `https://${config.s3Bucket}.s3.${config.s3Region}.amazonaws.com/${key}` : null;
    }
    case 'cos':
      return config.cosBucket && config.cosRegion
        ? `https://${config.cosBucket}.cos.${config.cosRegion}.myqcloud.com/${key}`
        : null;
    case 'obs': {
      if (!config.obsBucket || !config.obsEndpoint) return null;
      const { scheme, host } = splitEndpoint(config.obsEndpoint);
      return `${scheme}://${config.obsBucket}.${host}/${key}`;
    }
    case 'kodo': {
      // kodoEndpoint 即下载域名（与 readStoredFile 的私有下载一致）
      if (!config.kodoEndpoint) return null;
      const { scheme, host } = splitEndpoint(config.kodoEndpoint);
      return `${scheme}://${host}/${key}`;
    }
    case 'bos': {
      if (!config.bosBucket || !config.bosEndpoint) return null;
      const { scheme, host } = splitEndpoint(config.bosEndpoint);
      return `${scheme}://${config.bosBucket}.${host}/${key}`;
    }
    case 'azure': {
      if (!config.azureAccountName || !config.azureContainerName) return null;
      const base = config.azureEndpoint || `https://${config.azureAccountName}.blob.core.windows.net`;
      return `${trimTrailingSlash(base)}/${config.azureContainerName}/${key}`;
    }
    case 'sftp':
      return config.sftpBaseUrl ? `${trimTrailingSlash(config.sftpBaseUrl)}/${key}` : null;
    default:
      return null;
  }
}

/**
 * 用官方 SDK 本地签发临时下载直链（不发网络请求）；local/sftp 等不支持的返回 null。
 * config 需已被 withFileBucket 处理。
 */
export async function presignObjectUrl(
  config: FileStorageConfigRow,
  objectKey: string,
  expirySeconds: number,
  contentDisposition?: string,
): Promise<string | null> {
  switch (config.provider) {
    case 'oss': {
      const client = createOssClient(config);
      return client.signatureUrl(objectKey, {
        expires: expirySeconds,
        ...(contentDisposition ? { response: { 'content-disposition': contentDisposition } } : {}),
      });
    }
    case 's3': {
      const client = createS3Client(config);
      const { GetObjectCommand } = loadS3();
      const { getSignedUrl } = loadS3Presigner();
      return getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: config.s3Bucket!,
          Key: objectKey,
          ...(contentDisposition ? { ResponseContentDisposition: contentDisposition } : {}),
        }),
        { expiresIn: expirySeconds },
      );
    }
    case 'cos': {
      const cos = createCosClient(config);
      return new Promise<string>((resolve, reject) => {
        cos.getObjectUrl(
          {
            Bucket: config.cosBucket!,
            Region: config.cosRegion!,
            Key: objectKey,
            Sign: true,
            Expires: expirySeconds,
            ...(contentDisposition ? { Query: { 'response-content-disposition': contentDisposition } } : {}),
          },
          (err, data) => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve(data.Url)),
        );
      });
    }
    case 'obs': {
      const obs = createObsClient(config) as ObsClientType & {
        createSignedUrlSync(params: Record<string, unknown>): { SignedUrl: string };
      };
      return obs.createSignedUrlSync({
        Method: 'GET',
        Bucket: config.obsBucket!,
        Key: objectKey,
        Expires: expirySeconds,
        ...(contentDisposition ? { QueryParams: { 'response-content-disposition': contentDisposition } } : {}),
      }).SignedUrl;
    }
    case 'kodo': {
      const domain = config.publicBaseUrl || config.kodoEndpoint;
      if (!domain) return null;
      const { mac, conf } = createKodoUploader(config);
      const bucketManager = new (loadQiniu().rs.BucketManager)(mac, conf);
      const { scheme, host } = splitEndpoint(domain);
      const key = contentDisposition
        ? `${encodeObjectKey(objectKey)}?${new URLSearchParams({ 'response-content-disposition': contentDisposition })}`
        : objectKey;
      return bucketManager.privateDownloadUrl(
        `${scheme}://${host}`,
        key,
        Math.floor(Date.now() / 1000) + expirySeconds,
      );
    }
    case 'bos': {
      // BOS 自有域名忽略 responseContentDisposition。显式下载由调用方使用代理响应。
      if (contentDisposition) return null;
      const bosClient = createBosClient(config) as unknown as BosStreamClient;
      return bosClient.generatePresignedUrl(config.bosBucket!, objectKey, Math.floor(Date.now() / 1000), expirySeconds);
    }
    case 'azure': {
      const containerClient = createAzureBlobClient(config);
      const blockBlobClient = containerClient.getBlockBlobClient(objectKey);
      return blockBlobClient.generateSasUrl({
        permissions: loadAzureBlob().BlobSASPermissions.parse('r'),
        expiresOn: new Date(Date.now() + expirySeconds * 1000),
        ...(contentDisposition ? { contentDisposition } : {}),
      });
    }
    default:
      return null;
  }
}

/**
 * 公开直链；下载方式不是 public-* / 公共性来源不满足 / 无法拼接时返回 null。
 * 结果永久有效，可进入列表实体的 directUrl 字段（仅渲染用，禁止持久化）。
 */
export function buildPublicFileUrl(file: FileUrlSource, config?: FileStorageConfigRow): string | null {
  if (!config || !isPublicAccessAllowed(file, config)) return null;
  return buildPublicObjectUrl(withFileBucket(file, config), file.objectKey);
}

/**
 * 按存储配置的 accessStrategy 解析文件访问地址，降级链：public → presigned → proxy。
 * presigned 结果含过期时间，禁止长期缓存；签名失败（配置不完整/SDK 异常）自动降级 proxy。
 */
export async function resolveFileAccessUrl(
  file: FileUrlSource,
  config: FileStorageConfigRow,
  options?: { contentDisposition?: string },
): Promise<FileAccessUrlResult> {
  const effective = withFileBucket(file, config);
  const disposition = options?.contentDisposition;
  const proxy = {
    url: buildManagedFileProxyUrl(file.id, Boolean(disposition)),
    strategy: 'proxy' as const,
    expiresAt: null,
  };
  if (file.visibility === 'restricted') return proxy;
  const strategy = config.accessStrategy;
  if (!disposition && strategy.startsWith('public-') && isPublicAccessAllowed(file, config)) {
    const url = buildPublicObjectUrl(effective, file.objectKey);
    if (url) return { url, strategy: 'public', expiresAt: null };
  }
  if (strategy === 'presigned' || strategy.startsWith('public-')) {
    const expirySeconds = config.presignedExpirySeconds || 1800;
    try {
      const url = await presignObjectUrl(effective, file.objectKey, expirySeconds, disposition);
      if (url) return { url, strategy: 'presigned', expiresAt: new Date(Date.now() + expirySeconds * 1000) };
    } catch (err) {
      logger.warn(
        `文件直链签名失败，降级为服务端代理（file=${file.id} provider=${file.provider}）: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return proxy;
}

/**
 * 从存储配置中提取 bucket/容器 标识，上传时快照到 managed_files，
 * 防止后续修改配置中的 bucket 导致旧文件无法访问。
 * local / sftp 不使用 bucket 概念，返回 null。
 */
export function extractBucketName(config: FileStorageConfigRow): string | null {
  switch (config.provider) {
    case 'oss':
      return config.ossBucket ?? null;
    case 's3':
      return config.s3Bucket ?? null;
    case 'cos':
      return config.cosBucket ?? null;
    case 'obs':
      return config.obsBucket ?? null;
    case 'kodo':
      return config.kodoBucket ?? null;
    case 'bos':
      return config.bosBucket ?? null;
    case 'azure':
      return config.azureContainerName ?? null;
    default:
      return null;
  }
}

/**
 * 用文件记录中快照的 bucketName 覆盖 config 里对应 provider 的 bucket 字段，
 * 返回一个不影响原 config 的浅拷贝。对 local / sftp 或无快照的旧记录直接返回原 config。
 */
export function withFileBucket(
  file: { bucketName?: string | null; provider: string },
  config: FileStorageConfigRow,
): FileStorageConfigRow {
  if (!file.bucketName) return config;
  switch (config.provider) {
    case 'oss':
      return { ...config, ossBucket: file.bucketName };
    case 's3':
      return { ...config, s3Bucket: file.bucketName };
    case 'cos':
      return { ...config, cosBucket: file.bucketName };
    case 'obs':
      return { ...config, obsBucket: file.bucketName };
    case 'kodo':
      return { ...config, kodoBucket: file.bucketName };
    case 'bos':
      return { ...config, bosBucket: file.bucketName };
    case 'azure':
      return { ...config, azureContainerName: file.bucketName };
    default:
      return config;
  }
}
