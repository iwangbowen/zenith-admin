import type { BuildMiddleware } from '@smithy/types';
import type { PutBucketCorsCommandInput, PutBucketCorsCommandOutput } from '@aws-sdk/client-s3';
import type * as QiniuTypes from 'qiniu';
import type SftpClient from 'ssh2-sftp-client';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import path from 'node:path';
import type { FileStorageConfigRow } from '../../db/schema';
import { FILE_OBJECT_ACL_SUPPORT } from '@zenith/shared/platform';
import { HTTPException } from 'hono/http-exception';
import { formatDate } from '../datetime';
import { loadSftpClient } from '../ssh-loader';
import { inlineOrAttachmentDisposition } from '../content-disposition';
import { httpPost } from '../http-client';

// 惰性加载：各云存储 SDK 模块图大（Azure/ali-oss 实测 1.5-2.3s），仅在首次使用对应存储类型时加载。
// require() 返回 CJS module.exports 原对象，dev(tsx) 与 prod(node dist) 语义一致。
const require = createRequire(import.meta.url);
export const loadOss = () => require('ali-oss') as typeof import('ali-oss');
export const loadS3 = () => require('@aws-sdk/client-s3') as typeof import('@aws-sdk/client-s3');
export const loadS3Control = () => require('@aws-sdk/client-s3-control') as typeof import('@aws-sdk/client-s3-control');
export const loadS3Presigner = () =>
  require('@aws-sdk/s3-request-presigner') as typeof import('@aws-sdk/s3-request-presigner');
export const loadCos = () => require('cos-nodejs-sdk-v5') as typeof import('cos-nodejs-sdk-v5');
export const loadQiniu = () => require('qiniu') as typeof import('qiniu');
export const loadBaiduBce = () => require('@baiducloud/sdk') as typeof import('@baiducloud/sdk');
export const loadAzureBlob = () => require('@azure/storage-blob') as typeof import('@azure/storage-blob');
export const loadAzureIdentity = () => require('@azure/identity') as typeof import('@azure/identity');
export const loadAzureArmStorage = () => require('@azure/arm-storage') as typeof import('@azure/arm-storage');

// esdk-obs-nodejs 是 CJS 模块，无官方类型声明，运行时通过 require 加载
type ObsClientConstructor = new (opts: Record<string, string>) => ObsClientType;

// esdk-obs-nodejs 缺少官方类型声明，定义最小接口
export interface ObsClientType {
  putObject(params: Record<string, unknown>, cb: (err: unknown, result: unknown) => void): void;
  getObject(
    params: Record<string, unknown>,
    cb: (err: unknown, result: { InterfaceResult?: { Content?: NodeJS.ReadableStream } }) => void,
  ): void;
  deleteObject(params: Record<string, unknown>, cb: (err: unknown) => void): void;
}

export const DEFAULT_LOCAL_STORAGE_ROOT = 'storage/local';

/** @baiducloud/sdk 的类型声明缺少 putObject / generatePresignedUrl，按运行时实际签名补充 */
export interface BosStreamClient {
  putObject(
    bucket: string,
    key: string,
    data: NodeJS.ReadableStream,
    options: Record<string, unknown>,
  ): Promise<unknown>;
  generatePresignedUrl(bucket: string, key: string, timestamp: number, expirationInSeconds: number): string;
}

export interface OssMultipartClient {
  initMultipartUpload(
    name: string,
    options?: { mime?: string; headers?: Record<string, string> },
  ): Promise<{ uploadId?: string }>;
  _uploadPart(
    name: string,
    uploadId: string,
    partNo: number,
    data: { size: number; stream: Readable },
  ): Promise<{ etag?: string }>;
  completeMultipartUpload(
    name: string,
    uploadId: string,
    parts: Array<{ number: number; etag: string }>,
  ): Promise<unknown>;
  abortMultipartUpload(name: string, uploadId: string): Promise<unknown>;
}

export interface ObsMultipartResult<T> {
  CommonMsg?: { Status?: number; Code?: string; Message?: string };
  InterfaceResult?: T;
}

export interface ObsMultipartClient extends ObsClientType {
  initiateMultipartUpload(params: Record<string, unknown>): Promise<ObsMultipartResult<{ UploadId?: string }>>;
  uploadPart(params: Record<string, unknown>): Promise<ObsMultipartResult<{ ETag?: string }>>;
  completeMultipartUpload(params: Record<string, unknown>): Promise<ObsMultipartResult<unknown>>;
  abortMultipartUpload(params: Record<string, unknown>): Promise<ObsMultipartResult<unknown>>;
}

export interface BosMultipartClient extends BosStreamClient {
  initiateMultipartUpload(
    bucket: string,
    key: string,
    options?: Record<string, unknown>,
  ): Promise<{ body?: { uploadId?: string } }>;
  uploadPartFromDataUrl(
    bucket: string,
    key: string,
    uploadId: string,
    partNumber: number,
    partSize: number,
    dataUrl: string,
  ): Promise<{ http_headers?: { etag?: string } }>;
  completeMultipartUpload(
    bucket: string,
    key: string,
    uploadId: string,
    parts: Array<{ PartNumber: number; ETag: string }>,
  ): Promise<unknown>;
  abortMultipartUpload(bucket: string, key: string, uploadId: string): Promise<unknown>;
}

export function trimSlash(value?: string | null) {
  return value?.replaceAll(/^\/+|\/+$/g, '') ?? '';
}

export function buildObjectKey(originalName: string, basePath?: string | null) {
  const ext = path.extname(originalName).toLowerCase();
  const datePart = formatDate(new Date()).replaceAll('-', '/');
  const uniqueName = `${Date.now()}-${randomUUID().slice(0, 8)}${ext}`;
  return [trimSlash(basePath), datePart, uniqueName].filter(Boolean).join('/');
}

export function resolveLocalRoot(config: FileStorageConfigRow) {
  const configuredRoot = config.localRootPath?.trim() || DEFAULT_LOCAL_STORAGE_ROOT;
  return path.isAbsolute(configuredRoot) ? configuredRoot : path.resolve(process.cwd(), configuredRoot);
}

/** 解析上传对象 ACL；default（继承 Bucket）或该 provider 不支持的取值返回 null，表示不发送 ACL 参数 */
export function resolveObjectAcl(config: FileStorageConfigRow): 'private' | 'public-read' | 'public-read-write' | null {
  const acl = config.objectAcl;
  if (!acl || acl === 'default') return null;
  const supported = FILE_OBJECT_ACL_SUPPORT[config.provider];
  return supported?.includes(acl) ? acl : null;
}

type OssConnection = Pick<
  FileStorageConfigRow,
  'ossRegion' | 'ossEndpoint' | 'ossBucket' | 'ossAccessKeyId' | 'ossAccessKeySecret'
>;

export function createOssClient(config: OssConnection) {
  if (
    !config.ossRegion ||
    !config.ossEndpoint ||
    !config.ossBucket ||
    !config.ossAccessKeyId ||
    !config.ossAccessKeySecret
  ) {
    throw new Error('OSS 配置不完整');
  }
  return new (loadOss())({
    region: config.ossRegion,
    endpoint: config.ossEndpoint,
    bucket: config.ossBucket,
    accessKeyId: config.ossAccessKeyId,
    accessKeySecret: config.ossAccessKeySecret,
    // ali-oss 默认 secure:false，无协议 endpoint 会拼出 http:// 签名 URL（浏览器混合内容拦截）；
    // 与 splitEndpoint 语义一致：仅显式 http:// 时才走 http
    secure: !config.ossEndpoint.startsWith('http://'),
  });
}

/** 使用与上传一致的 OSS SDK 签名。原生 get/putBucketCORS 会丢弃 ResponseVary。 */
export async function requestOssBucketCors(config: OssConnection, content?: string) {
  const client = createOssClient(config) as unknown as {
    request(params: Record<string, unknown>): Promise<{ data?: unknown }>;
  };
  const result = await client.request({
    method: content === undefined ? 'GET' : 'PUT',
    bucket: config.ossBucket,
    subres: 'cors',
    successStatuses: [200],
    timeout: 5000,
    ...(content === undefined
      ? { xmlResponse: true }
      : { content: Buffer.from(content, 'utf8'), mime: 'application/xml' }),
  });
  if (content === undefined && result.data == null) throw new Error('OSS 未返回 CORS 配置');
  return result.data;
}

export function createS3Client(config: FileStorageConfigRow) {
  if (!config.s3Region || !config.s3Bucket || !config.s3AccessKeyId || !config.s3SecretAccessKey) {
    throw new Error('S3 配置不完整');
  }
  return new (loadS3().S3Client)({
    region: config.s3Region,
    ...(config.s3Endpoint ? { endpoint: config.s3Endpoint } : {}),
    credentials: {
      accessKeyId: config.s3AccessKeyId,
      secretAccessKey: config.s3SecretAccessKey,
    },
    forcePathStyle: config.s3ForcePathStyle ?? false,
  });
}

export function createS3ControlClient(config: FileStorageConfigRow) {
  if (!config.s3Region || !config.s3AccountId || !config.s3AccessKeyId || !config.s3SecretAccessKey) {
    throw new Error('S3 Control 配置不完整');
  }
  return new (loadS3Control().S3ControlClient)({
    region: config.s3Region,
    credentials: {
      accessKeyId: config.s3AccessKeyId,
      secretAccessKey: config.s3SecretAccessKey,
    },
  });
}

export function createCosClient(config: FileStorageConfigRow) {
  if (!config.cosRegion || !config.cosBucket || !config.cosSecretId || !config.cosSecretKey) {
    throw new Error('腾讯云 COS 配置不完整');
  }
  return new (loadCos())({
    SecretId: config.cosSecretId,
    SecretKey: config.cosSecretKey,
  });
}

export function createObsClient(config: FileStorageConfigRow): ObsClientType {
  if (!config.obsEndpoint || !config.obsBucket || !config.obsAccessKeyId || !config.obsSecretAccessKey) {
    throw new Error('华为云 OBS 配置不完整');
  }
  const ObsClientCtor = require('esdk-obs-nodejs') as ObsClientConstructor;
  return new ObsClientCtor({
    access_key_id: config.obsAccessKeyId,
    secret_access_key: config.obsSecretAccessKey,
    server: config.obsEndpoint,
  });
}

export function createKodoUploader(config: FileStorageConfigRow) {
  if (!config.kodoAccessKey || !config.kodoSecretKey || !config.kodoBucket) {
    throw new Error('七牛云 Kodo 配置不完整');
  }
  const qiniu = loadQiniu();
  const mac = new qiniu.auth.digest.Mac(config.kodoAccessKey, config.kodoSecretKey);
  const putPolicy = new qiniu.rs.PutPolicy({ scope: config.kodoBucket });
  const uploadToken = putPolicy.uploadToken(mac);
  const zone = config.kodoRegion
    ? ((qiniu.zone as Record<string, unknown>)[config.kodoRegion] as QiniuTypes.conf.Zone | undefined)
    : undefined;
  const conf = new qiniu.conf.Config({ zone });
  return { uploadToken, formUploader: new qiniu.form_up.FormUploader(conf), mac, conf };
}

export function createBosClient(config: FileStorageConfigRow) {
  if (!config.bosEndpoint || !config.bosBucket || !config.bosAccessKeyId || !config.bosSecretAccessKey) {
    throw new Error('百度云 BOS 配置不完整');
  }
  // @baiducloud/sdk 默认 protocol:'http'，无协议 endpoint 会签出 http:// URL；仅显式 http:// 时才走 http。
  // 类型声明缺少 protocol 配置项（运行时支持，见 sdk src/config.js），故做断言
  const options = {
    endpoint: config.bosEndpoint,
    credentials: { ak: config.bosAccessKeyId, sk: config.bosSecretAccessKey },
    protocol: config.bosEndpoint.startsWith('http://') ? 'http' : 'https',
  };
  const { BosClient } = loadBaiduBce();
  return new BosClient(options as unknown as ConstructorParameters<typeof BosClient>[0]);
}

export function createAzureBlobServiceClient(config: FileStorageConfigRow) {
  if (!config.azureAccountName || !config.azureAccountKey || !config.azureContainerName) {
    throw new Error('Azure Blob 配置不完整');
  }
  const { BlobServiceClient, StorageSharedKeyCredential } = loadAzureBlob();
  const credential = new StorageSharedKeyCredential(config.azureAccountName, config.azureAccountKey);
  const url = config.azureEndpoint || `https://${config.azureAccountName}.blob.core.windows.net`;
  return new BlobServiceClient(url, credential);
}

export function createAzureBlobClient(config: FileStorageConfigRow) {
  return createAzureBlobServiceClient(config).getContainerClient(config.azureContainerName!);
}

export function isMissingStorageCors(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const details = error as { code?: string; Code?: string; name?: string; body?: { code?: string } };
  return [details.code, details.Code, details.name, details.body?.code].includes('NoSuchCORSConfiguration');
}

/** 读取规则并保留写回所需的云端选项。 */
export async function loadStorageBucketCors(config: FileStorageConfigRow): Promise<{
  rules: unknown;
  versionData?: unknown;
  write: (rules: Record<string, unknown>[]) => Promise<unknown>;
}> {
  switch (config.provider) {
    case 's3': {
      const client = createS3Client(config);
      const { GetBucketCorsCommand, PutBucketCorsCommand } = loadS3();
      const options = () => ({ abortSignal: AbortSignal.timeout(12000) });
      const { CORSRules } = await client
        .send(new GetBucketCorsCommand({ Bucket: config.s3Bucket! }), options())
        .catch((error: unknown) => {
          if (isMissingStorageCors(error)) return { CORSRules: [] };
          throw error;
        });
      return {
        rules: CORSRules,
        write: (rules) => {
          const command = new PutBucketCorsCommand({
            Bucket: config.s3Bucket!,
            CORSConfiguration: { CORSRules: rules as unknown as import('@aws-sdk/client-s3').CORSRule[] },
          });
          // 兼容 R2 等端点。AWS S3 也接受传统 Content-MD5 检查 XML 完整性。
          const applyContentMd5: BuildMiddleware<PutBucketCorsCommandInput, PutBucketCorsCommandOutput> =
            (next) => (args) => {
              const request = args.request as { body: string; headers: Record<string, string> };
              for (const header of Object.keys(request.headers)) {
                if (/^x-amz-(?:sdk-)?checksum-/i.test(header)) delete request.headers[header];
              }
              request.headers['content-md5'] = createHash('md5').update(request.body).digest('base64');
              return next(args);
            };
          command.middlewareStack.addRelativeTo(applyContentMd5, {
            name: 'storageCorsContentMd5',
            relation: 'after',
            toMiddleware: 'flexibleChecksumsMiddleware',
          });
          return client.send(command, options());
        },
      };
    }
    case 'cos': {
      const client = createCosClient(config);
      const params = { Bucket: config.cosBucket!, Region: config.cosRegion! };
      const data = await new Promise<import('cos-nodejs-sdk-v5').GetBucketCorsResult>((resolve, reject) => {
        client.getBucketCors(params, (error, result) => (error ? reject(error) : resolve(result)));
      });
      return {
        rules: data.CORSRules,
        versionData: data.ResponseVary,
        write: (rules) =>
          new Promise((resolve, reject) => {
            client.putBucketCors(
              {
                ...params,
                CORSRules: rules as import('cos-nodejs-sdk-v5').CORSRule[],
                ResponseVary: data.ResponseVary,
              },
              (error, result) => (error ? reject(error) : resolve(result)),
            );
          }),
      };
    }
    case 'obs': {
      const client = createObsClient(config) as ObsClientType & {
        getBucketCors(params: Record<string, unknown>): Promise<ObsMultipartResult<{ CorsRules?: unknown }>>;
        setBucketCors(params: Record<string, unknown>): Promise<ObsMultipartResult<unknown>>;
      };
      const params = { Bucket: config.obsBucket! };
      const result = await client.getBucketCors(params);
      const rules =
        result.CommonMsg?.Code === 'NoSuchCORSConfiguration' ? [] : assertObsOk(result, '读取 OBS CORS')?.CorsRules;
      return {
        rules,
        write: async (rules) => {
          const { CommonMsg } = await client.setBucketCors({ ...params, CorsRules: rules });
          if (!CommonMsg?.Status || CommonMsg.Status >= 300) throw new Error('OBS 写入 Bucket CORS 失败');
        },
      };
    }
    case 'bos': {
      const client = createBosClient(config) as unknown as {
        sendRequest(
          method: string,
          params: Record<string, unknown>,
        ): Promise<{ body?: { corsConfiguration?: unknown } }>;
      };
      const params = { bucketName: config.bosBucket!, params: { cors: '' } };
      const result = await client.sendRequest('GET', params).catch((error: unknown) => {
        if (isMissingStorageCors(error)) return { body: { corsConfiguration: [] } };
        throw error;
      });
      return {
        rules: result.body?.corsConfiguration,
        write: (rules) =>
          client.sendRequest('PUT', {
            ...params,
            params: { ...params.params },
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ corsConfiguration: rules }),
          }),
      };
    }
    case 'kodo': {
      const { mac, conf } = createKodoUploader(config);
      const client = new (loadQiniu().rs.BucketManager)(mac, conf);
      const result = await client.getCorsRules(config.kodoBucket!);
      if (!result.ok()) throw new Error('七牛云读取空间 CORS 失败');
      return {
        rules: result.data,
        write: async (rules) => {
          const updated = await client.putCorsRules(
            config.kodoBucket!,
            rules as Parameters<typeof client.putCorsRules>[1],
          );
          if (!updated.ok()) throw new Error('七牛云写入空间 CORS 失败');
        },
      };
    }
    case 'azure': {
      const client = createAzureBlobServiceClient(config);
      const options = () => ({ abortSignal: AbortSignal.timeout(12000) });
      const result = await client.getProperties(options());
      return {
        rules: result.cors ?? [],
        write: (rules) =>
          client.setProperties({ cors: rules as unknown as import('@azure/storage-blob').CorsRule[] }, options()),
      };
    }
    default:
      throw new HTTPException(400, { message: `当前存储类型不支持 CORS 设置：${config.provider}` });
  }
}

export async function connectSftp(config: FileStorageConfigRow): Promise<SftpClient> {
  if (!config.sftpHost || !config.sftpUsername) {
    throw new Error('SFTP 配置不完整');
  }
  const SftpClient = await loadSftpClient();
  const client = new SftpClient();
  await client.connect({
    host: config.sftpHost,
    port: config.sftpPort ?? 22,
    username: config.sftpUsername,
    ...(config.sftpPrivateKey ? { privateKey: config.sftpPrivateKey } : { password: config.sftpPassword ?? '' }),
  });
  return client;
}

export async function sftpOperation<T>(
  config: FileStorageConfigRow,
  fn: (client: SftpClient) => Promise<T>,
): Promise<T> {
  const client = await connectSftp(config);
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export interface UploadObjectMetadata {
  mimeType?: string;
  originalName?: string;
}

export function uploadContentDisposition({ mimeType, originalName }: UploadObjectMetadata) {
  return originalName ? inlineOrAttachmentDisposition(mimeType ?? '', originalName) : undefined;
}

export function assertObsOk<T>(result: ObsMultipartResult<T>, action: string): T {
  const status = result.CommonMsg?.Status ?? 0;
  if (status >= 300) {
    throw new Error(
      `OBS ${action} 失败: ${result.CommonMsg?.Code ?? status} ${result.CommonMsg?.Message ?? ''}`.trim(),
    );
  }
  if (!result.InterfaceResult) throw new Error(`OBS ${action} 失败：未返回结果`);
  return result.InterfaceResult;
}

export function makeAzureBlockId(partNumber: number): string {
  return Buffer.from(String(partNumber).padStart(6, '0')).toString('base64');
}

export async function setKodoContentDisposition(config: FileStorageConfigRow, objectKey: string, disposition: string) {
  const qiniu = loadQiniu();
  const mac = new qiniu.auth.digest.Mac(config.kodoAccessKey!, config.kodoSecretKey!);
  const entry = qiniu.util.encodedEntry(config.kodoBucket!, objectKey);
  const encodedDisposition = qiniu.util.urlsafeBase64Encode(disposition);
  const url = `https://rs.qiniuapi.com/chgm/${entry}/contentDisposition/${encodedDisposition}`;
  const contentType = 'application/x-www-form-urlencoded';
  const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const requestHeaders = { 'Content-Type': contentType, 'X-Qiniu-Date': date };
  const token = qiniu.util.generateAccessTokenV2(mac, url, 'POST', contentType, '', requestHeaders);
  const response = await httpPost(url, '', {
    headers: { ...requestHeaders, Authorization: token },
    timeout: 15000,
    httpLog: { level: 'off' },
  });
  await response.raw.body?.cancel();
  if (!response.ok) throw new Error(`七牛云设置文件元数据失败：HTTP ${response.status}`);
}
