import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { PassThrough, Readable } from 'node:stream';
import path from 'node:path';
import type { FileStorageConfigRow, ManagedFileRow } from '../../db/schema';
import { HTTPException } from 'hono/http-exception';
import { httpGet } from '../http-client';
import logger from '../logger';
import {
  connectSftp,
  createAzureBlobClient,
  createBosClient,
  createCosClient,
  createKodoUploader,
  createObsClient,
  createOssClient,
  createS3Client,
  loadQiniu,
  loadS3,
  resolveLocalRoot,
  resolveObjectAcl,
  sftpOperation,
  type BosStreamClient,
  type ObsClientType,
} from './clients';
import {
  buildPublicObjectUrl,
  extractBucketName,
  presignObjectUrl,
  resolvePublicAccess,
  withFileBucket,
  type FileAccessUrlResult,
} from './access-url';

export interface StoredFileRange {
  start: number;
  end: number;
}

/** 流式对象下载的显式硬超时（含传输全过程），避免长传输无界挂起。 */
const OBJECT_DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

/** 读取对象所需的最小文件快照：managed_files 行满足，分片会话行（尚未落库为托管文件）也能构造 */
export type StoredObjectSource = Pick<
  ManagedFileRow,
  'objectKey' | 'bucketName' | 'provider' | 'mimeType' | 'originalName'
>;

export async function readStoredFile(file: StoredObjectSource, config: FileStorageConfigRow, range?: StoredFileRange) {
  const effectiveConfig = withFileBucket(file, config);
  const contentType = file.mimeType ?? 'application/octet-stream';
  const fileName = file.originalName;

  if (effectiveConfig.provider === 'local') {
    const filePath = path.join(resolveLocalRoot(effectiveConfig), ...file.objectKey.split('/'));
    let handle;
    try {
      handle = await fs.open(filePath, 'r');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        throw new HTTPException(410, { message: '文件内容已不存在，请重新生成或上传' });
      throw error;
    }
    const stream = Readable.toWeb(
      handle.createReadStream(range ? { start: range.start, end: range.end } : undefined),
    ) as ReadableStream<Uint8Array>;
    return { stream, contentType, fileName };
  }

  if (effectiveConfig.provider === 'oss') {
    const client = createOssClient(effectiveConfig);
    // ali-oss getStream 返回 Node.js Readable，直接转为 Web ReadableStream
    const { stream: nodeStream } = await client.getStream(file.objectKey);
    const stream = Readable.toWeb(nodeStream as import('node:stream').Readable) as ReadableStream<Uint8Array>;
    return { stream, contentType, fileName };
  }

  if (effectiveConfig.provider === 's3') {
    const client = createS3Client(effectiveConfig);
    const { GetObjectCommand } = loadS3();
    const response = await client.send(
      new GetObjectCommand({
        Bucket: effectiveConfig.s3Bucket!,
        Key: file.objectKey,
        ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}),
      }),
    );
    // AWS SDK v3 Body.transformToWebStream() 直接返回 Web ReadableStream
    const stream = response.Body!.transformToWebStream() as ReadableStream<Uint8Array>;
    return { stream, contentType, fileName };
  }

  if (effectiveConfig.provider === 'cos') {
    const cos = createCosClient(effectiveConfig);
    // getObjectStream 同步返回 http.IncomingMessage（Readable），真正流式下载
    const nodeStream = cos.getObjectStream({
      Bucket: effectiveConfig.cosBucket!,
      Region: effectiveConfig.cosRegion!,
      Key: file.objectKey,
    }) as unknown as import('node:stream').Readable;
    const stream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
    return { stream, contentType, fileName };
  }

  if (effectiveConfig.provider === 'obs') {
    const obs = createObsClient(effectiveConfig);
    // SaveAsStream:true 时回调在收到响应头后立即触发，Content 为 IncomingMessage（Readable）
    const nodeStream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => {
      obs.getObject({ Bucket: effectiveConfig.obsBucket!, Key: file.objectKey, SaveAsStream: true }, (err, result) => {
        if (err) reject(new Error(String((err as { message?: string }).message ?? JSON.stringify(err))));
        else if (!result?.InterfaceResult?.Content) reject(new Error('OBS getObject 未返回数据流'));
        else resolve(result.InterfaceResult.Content);
      });
    });
    const stream = Readable.toWeb(nodeStream as Readable) as ReadableStream<Uint8Array>;
    return { stream, contentType, fileName };
  }

  if (effectiveConfig.provider === 'kodo') {
    const { mac, conf } = createKodoUploader(effectiveConfig);
    const domain = effectiveConfig.kodoEndpoint ?? '';
    const bucketManager = new (loadQiniu().rs.BucketManager)(mac, conf);
    const privateUrl = bucketManager.privateDownloadUrl(domain, file.objectKey, Math.floor(Date.now() / 1000) + 3600);
    const response = await httpGet(privateUrl, {
      timeout: OBJECT_DOWNLOAD_TIMEOUT_MS,
      httpLog: { logResponseBody: false },
    });
    if (!response.ok) throw new Error(`Kodo 下载失败: ${response.status}`);
    const stream = response.raw.body as ReadableStream<Uint8Array>;
    return { stream, contentType, fileName };
  }

  if (effectiveConfig.provider === 'bos') {
    const bosClient = createBosClient(effectiveConfig);
    // BOS getObject 始终缓冲到内存，改用预签名 URL 流式下载
    const presignedUrl = (bosClient as unknown as BosStreamClient).generatePresignedUrl(
      effectiveConfig.bosBucket!,
      file.objectKey,
      Math.floor(Date.now() / 1000),
      3600,
    );
    const response = await httpGet(presignedUrl, {
      timeout: OBJECT_DOWNLOAD_TIMEOUT_MS,
      httpLog: { logResponseBody: false },
    });
    if (!response.ok) throw new Error(`BOS 下载失败: ${response.status}`);
    const stream = response.raw.body as ReadableStream<Uint8Array>;
    return { stream, contentType, fileName };
  }

  if (effectiveConfig.provider === 'azure') {
    const containerClient = createAzureBlobClient(effectiveConfig);
    const blockBlobClient = containerClient.getBlockBlobClient(file.objectKey);
    const response = await blockBlobClient.download();
    const nodeStream = response.readableStreamBody as import('node:stream').Readable;
    const stream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
    return { stream, contentType, fileName };
  }

  if (effectiveConfig.provider === 'sftp') {
    const remotePath = [effectiveConfig.sftpRootPath?.replace(/\/+$/, ''), ...file.objectKey.split('/')]
      .filter(Boolean)
      .join('/');
    const client = await connectSftp(effectiveConfig);
    const passThrough = new PassThrough();
    // 不 await get：远端流持续 pipe 到 passThrough，消费端并发读取，读完/出错后再关闭连接
    void client
      .get(remotePath, passThrough)
      .then(() => client.end())
      .catch((err: unknown) => {
        passThrough.destroy(err instanceof Error ? err : new Error(String(err)));
        void client.end();
      });
    const stream = Readable.toWeb(passThrough) as ReadableStream<Uint8Array>;
    return { stream, contentType, fileName };
  }

  throw new Error(`不支持的存储类型: ${effectiveConfig.provider}`);
}

export async function deleteObjectByConfig(
  config: FileStorageConfigRow,
  objectKey: string,
  bucketName?: string | null,
) {
  const effectiveConfig = withFileBucket({ bucketName, provider: config.provider }, config);
  if (effectiveConfig.provider === 'local') {
    const filePath = path.join(resolveLocalRoot(effectiveConfig), ...objectKey.split('/'));
    try {
      await fs.unlink(filePath);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return;
  }

  if (effectiveConfig.provider === 'oss') {
    const client = createOssClient(effectiveConfig);
    await client.delete(objectKey);
    return;
  }

  if (effectiveConfig.provider === 's3') {
    const client = createS3Client(effectiveConfig);
    const { DeleteObjectCommand } = loadS3();
    await client.send(
      new DeleteObjectCommand({
        Bucket: effectiveConfig.s3Bucket!,
        Key: objectKey,
      }),
    );
    return;
  }

  if (effectiveConfig.provider === 'cos') {
    const cos = createCosClient(effectiveConfig);
    await new Promise<void>((resolve, reject) => {
      cos.deleteObject(
        {
          Bucket: effectiveConfig.cosBucket!,
          Region: effectiveConfig.cosRegion!,
          Key: objectKey,
        },
        (err) => {
          if (err) reject(new Error(String(err.message ?? err)));
          else resolve();
        },
      );
    });
    return;
  }

  if (effectiveConfig.provider === 'obs') {
    const obs = createObsClient(effectiveConfig);
    await new Promise<void>((resolve, reject) => {
      obs.deleteObject({ Bucket: effectiveConfig.obsBucket!, Key: objectKey }, (err) => {
        if (err) reject(new Error(String((err as { message?: string }).message ?? JSON.stringify(err))));
        else resolve();
      });
    });
    return;
  }

  if (effectiveConfig.provider === 'kodo') {
    const { mac, conf } = createKodoUploader(effectiveConfig);
    const bucketManager = new (loadQiniu().rs.BucketManager)(mac, conf);
    await new Promise<void>((resolve, reject) => {
      bucketManager.delete(effectiveConfig.kodoBucket!, objectKey, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
    return;
  }

  if (effectiveConfig.provider === 'bos') {
    const bosClient = createBosClient(effectiveConfig);
    await bosClient.deleteObject(effectiveConfig.bosBucket!, objectKey);
    return;
  }

  if (effectiveConfig.provider === 'azure') {
    const containerClient = createAzureBlobClient(effectiveConfig);
    await containerClient.deleteBlob(objectKey);
    return;
  }

  if (effectiveConfig.provider === 'sftp') {
    await sftpOperation(effectiveConfig, async (client) => {
      const remotePath = [effectiveConfig.sftpRootPath?.replace(/\/+$/, ''), ...objectKey.split('/')]
        .filter(Boolean)
        .join('/');
      await client.delete(remotePath, true);
    });
    return;
  }

  throw new Error(`不支持的存储类型: ${effectiveConfig.provider}`);
}

export async function deleteStoredFile(file: ManagedFileRow, config: FileStorageConfigRow) {
  await deleteObjectByConfig(config, file.objectKey, file.bucketName);
}

// ─── 存储对象浏览（真实对象列表，非 managed_files 视图）────────────────────────

/** 不透明游标：对象存储使用 marker / continuation token，本地与 SFTP 使用 offset */
export interface StorageListCursor {
  marker?: string;
  token?: string;
  offset?: number;
}

export interface StorageListObject {
  key: string;
  size: number | null;
  lastModified: Date | null;
  etag: string | null;
}

export interface StorageListPage {
  prefixes: string[];
  objects: StorageListObject[];
  nextCursor: StorageListCursor | null;
}

export interface StorageListInput {
  /** 完整对象 key 前缀，目录场景以 / 结尾 */
  prefix: string;
  cursor?: StorageListCursor;
  limit: number;
}

function dateOrNull(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

async function listLocalObjects(config: FileStorageConfigRow, input: StorageListInput): Promise<StorageListPage> {
  const root = resolveLocalRoot(config);
  const directory = path.join(root, ...input.prefix.split('/').filter(Boolean));
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new HTTPException(404, { message: '目录不存在' });
    throw error;
  });
  const sorted = entries.sort((a, b) => a.name.localeCompare(b.name));
  const offset = input.cursor?.offset ?? 0;
  const prefixes: string[] = [];
  const objects: StorageListObject[] = [];
  let consumed = 0;
  for (const entry of sorted.slice(offset)) {
    if (prefixes.length + objects.length >= input.limit) break;
    const key = `${input.prefix}${entry.name}`;
    if (entry.isDirectory()) {
      prefixes.push(`${key}/`);
    } else {
      const stat = await fs.stat(path.join(directory, entry.name));
      objects.push({ key, size: stat.size, lastModified: stat.mtime, etag: null });
    }
    consumed++;
  }
  const nextOffset = offset + consumed;
  return { prefixes, objects, nextCursor: nextOffset < sorted.length ? { offset: nextOffset } : null };
}

async function listSftpObjects(config: FileStorageConfigRow, input: StorageListInput): Promise<StorageListPage> {
  const root = config.sftpRootPath?.replace(/\/+$/, '') ?? '';
  const remoteDirectory = [root, ...input.prefix.split('/').filter(Boolean)].filter(Boolean).join('/') || '.';
  const entries = (await sftpOperation(config, (client) => client.list(remoteDirectory))) as unknown as Array<{
    name: string;
    type?: string;
    size?: number;
    modifyTime?: number;
  }>;
  const sorted = entries.sort((a, b) => a.name.localeCompare(b.name));
  const offset = input.cursor?.offset ?? 0;
  const prefixes: string[] = [];
  const objects: StorageListObject[] = [];
  let consumed = 0;
  for (const entry of sorted.slice(offset)) {
    if (prefixes.length + objects.length >= input.limit) break;
    const key = `${input.prefix}${entry.name}`;
    if (entry.type === 'd' || entry.type === 'directory') {
      prefixes.push(`${key}/`);
    } else {
      objects.push({
        key,
        size: entry.size ?? null,
        lastModified: entry.modifyTime ? new Date(entry.modifyTime) : null,
        etag: null,
      });
    }
    consumed++;
  }
  const nextOffset = offset + consumed;
  return { prefixes, objects, nextCursor: nextOffset < sorted.length ? { offset: nextOffset } : null };
}

/** 列出当前目录层级的真实对象；目录分隔符统一为 / */
export async function listStorageObjects(
  config: FileStorageConfigRow,
  input: StorageListInput,
): Promise<StorageListPage> {
  switch (config.provider) {
    case 'local':
      return listLocalObjects(config, input);
    case 'sftp':
      return listSftpObjects(config, input);
    case 's3': {
      const client = createS3Client(config);
      const { ListObjectsV2Command } = loadS3();
      const result = await client.send(
        new ListObjectsV2Command({
          Bucket: config.s3Bucket!,
          Prefix: input.prefix,
          Delimiter: '/',
          MaxKeys: input.limit,
          ...(input.cursor?.token ? { ContinuationToken: input.cursor.token } : {}),
        }),
      );
      return {
        prefixes: (result.CommonPrefixes ?? []).map((item) => item.Prefix).filter(Boolean) as string[],
        objects: (result.Contents ?? []).map((item) => ({
          key: item.Key!,
          size: item.Size ?? null,
          lastModified: item.LastModified ?? null,
          etag: item.ETag ?? null,
        })),
        nextCursor: result.IsTruncated && result.NextContinuationToken ? { token: result.NextContinuationToken } : null,
      };
    }
    case 'oss': {
      const client = createOssClient(config) as unknown as {
        list(query: Record<string, unknown>): Promise<{
          objects?: Array<{ name: string; size: number; lastModified: string | Date; etag?: string }>;
          prefixes?: string[];
          nextMarker?: string;
        }>;
      };
      const result = (await client.list({
        prefix: input.prefix,
        delimiter: '/',
        'max-keys': input.limit,
        ...(input.cursor?.marker ? { marker: input.cursor.marker } : {}),
      })) as unknown as {
        objects?: Array<{ name: string; size: number; lastModified: string | Date; etag?: string }>;
        prefixes?: string[];
        nextMarker?: string;
      };
      return {
        prefixes: result.prefixes ?? [],
        objects: (result.objects ?? []).map((item) => ({
          key: item.name,
          size: item.size ?? null,
          lastModified: dateOrNull(item.lastModified),
          etag: item.etag ?? null,
        })),
        nextCursor: result.nextMarker ? { marker: result.nextMarker } : null,
      };
    }
    case 'cos': {
      const cos = createCosClient(config);
      const result = (await cos.getBucket({
        Bucket: config.cosBucket!,
        Region: config.cosRegion!,
        Prefix: input.prefix,
        Delimiter: '/',
        MaxKeys: input.limit,
        ...(input.cursor?.marker ? { Marker: input.cursor.marker } : {}),
      })) as unknown as {
        Contents?: Array<{ Key: string; Size: string | number; LastModified: string; ETag?: string }>;
        CommonPrefixes?: Array<{ Prefix: string }>;
        IsTruncated?: boolean | string;
        NextMarker?: string;
      };
      return {
        prefixes: (result.CommonPrefixes ?? []).map((item) => item.Prefix),
        objects: (result.Contents ?? []).map((item) => ({
          key: item.Key,
          size: Number(item.Size) || null,
          lastModified: dateOrNull(item.LastModified),
          etag: item.ETag ?? null,
        })),
        nextCursor:
          (result.IsTruncated === true || result.IsTruncated === 'true') && result.NextMarker
            ? { marker: result.NextMarker }
            : null,
      };
    }
    case 'obs': {
      const obs = createObsClient(config) as ObsClientType & {
        listObjects(
          params: Record<string, unknown>,
          cb: (
            err: unknown,
            result: {
              InterfaceResult?: {
                Contents?: Array<{ Key: string; Size: number; LastModified: string; ETag?: string }>;
                CommonPrefixes?: Array<{ Prefix: string }>;
                IsTruncated?: boolean;
                NextMarker?: string;
              };
            },
          ) => void,
        ): void;
      };
      const result = await new Promise<{
        Contents?: Array<{ Key: string; Size: number; LastModified: string; ETag?: string }>;
        CommonPrefixes?: Array<{ Prefix: string }>;
        IsTruncated?: boolean;
        NextMarker?: string;
      }>((resolve, reject) => {
        obs.listObjects(
          {
            Bucket: config.obsBucket!,
            Prefix: input.prefix,
            Delimiter: '/',
            MaxKeys: input.limit,
            ...(input.cursor?.marker ? { Marker: input.cursor.marker } : {}),
          },
          (err, data) => {
            if (err) reject(err instanceof Error ? err : new Error(String(err)));
            else resolve(data.InterfaceResult ?? {});
          },
        );
      });
      return {
        prefixes: (result.CommonPrefixes ?? []).map((item) => item.Prefix),
        objects: (result.Contents ?? []).map((item) => ({
          key: item.Key,
          size: item.Size ?? null,
          lastModified: dateOrNull(item.LastModified),
          etag: item.ETag ?? null,
        })),
        nextCursor: result.IsTruncated && result.NextMarker ? { marker: result.NextMarker } : null,
      };
    }
    case 'kodo': {
      const { mac, conf } = createKodoUploader(config);
      const manager = new (loadQiniu().rs.BucketManager)(mac, conf);
      const response = await manager.listPrefix(config.kodoBucket!, {
        prefix: input.prefix,
        delimiter: '/',
        limit: input.limit,
        ...(input.cursor?.marker ? { marker: input.cursor.marker } : {}),
      });
      const result = response.data;
      return {
        prefixes: result.commonPrefixes ?? [],
        objects: (result.items ?? []).map((item) => ({
          key: item.key,
          size: item.fsize ?? null,
          lastModified: item.putTime ? new Date(item.putTime / 10_000) : null,
          etag: item.hash ?? null,
        })),
        nextCursor: result.marker ? { marker: result.marker } : null,
      };
    }
    case 'bos': {
      const client = createBosClient(config) as unknown as {
        listObjects(
          bucket: string,
          options: Record<string, unknown>,
        ): Promise<{
          body?: {
            contents?: Array<{ key: string; size: number; lastModified: string; eTag?: string }>;
            commonPrefixes?: Array<{ prefix: string }>;
            isTruncated?: boolean;
            nextMarker?: string;
          };
        }>;
      };
      const response = await client.listObjects(config.bosBucket!, {
        prefix: input.prefix,
        delimiter: '/',
        maxKeys: input.limit,
        ...(input.cursor?.marker ? { marker: input.cursor.marker } : {}),
      });
      const result = response.body ?? {};
      return {
        prefixes: (result.commonPrefixes ?? []).map((item) => item.prefix),
        objects: (result.contents ?? []).map((item) => ({
          key: item.key,
          size: item.size ?? null,
          lastModified: dateOrNull(item.lastModified),
          etag: item.eTag ?? null,
        })),
        nextCursor: result.isTruncated && result.nextMarker ? { marker: result.nextMarker } : null,
      };
    }
    case 'azure': {
      const container = createAzureBlobClient(config);
      const page = await container
        .listBlobsByHierarchy('/', {
          prefix: input.prefix,
          ...(input.cursor?.token ? { continuationToken: input.cursor.token } : {}),
        })
        .byPage({ maxPageSize: input.limit, ...(input.cursor?.token ? { continuationToken: input.cursor.token } : {}) })
        .next();
      const value = page.value as unknown as {
        segment?: {
          blobPrefixes?: Array<{ name: string }>;
          blobItems?: Array<{
            name: string;
            properties?: { contentLength?: number; lastModified?: Date; etag?: string };
          }>;
        };
        continuationToken?: string;
      };
      return {
        prefixes: (value?.segment?.blobPrefixes ?? []).map((item) => item.name),
        objects: (value?.segment?.blobItems ?? []).map((item) => ({
          key: item.name,
          size: item.properties?.contentLength ?? null,
          lastModified: item.properties?.lastModified ?? null,
          etag: item.properties?.etag ?? null,
        })),
        nextCursor: value?.continuationToken ? { token: value.continuationToken } : null,
      };
    }
    default:
      throw new HTTPException(400, { message: `当前存储类型不支持对象浏览：${config.provider}` });
  }
}

/**
 * 未登记对象的直链：公开策略 / 临时签名；proxy 由调用方签发短时令牌地址。
 * 不依赖 managed_files 快照，按当前配置状态判断。
 */
export async function resolveStorageObjectDirectUrl(
  config: FileStorageConfigRow,
  objectKey: string,
  contentDisposition?: string,
): Promise<FileAccessUrlResult | null> {
  const objectAcl = resolveObjectAcl(config);
  const publicAccess = resolvePublicAccess(config, objectAcl);
  if (config.accessStrategy.startsWith('public-') && publicAccess) {
    const url = buildPublicObjectUrl(config, objectKey);
    if (url) return { url, strategy: 'public', expiresAt: null };
  }
  if (config.accessStrategy === 'presigned' || config.accessStrategy.startsWith('public-')) {
    const expirySeconds = config.presignedExpirySeconds || 1800;
    try {
      const url = await presignObjectUrl(config, objectKey, expirySeconds, contentDisposition);
      if (url) return { url, strategy: 'presigned', expiresAt: new Date(Date.now() + expirySeconds * 1000) };
    } catch (error) {
      logger.warn(
        `[storage-browse] 对象签名失败 config=${config.id} key=${objectKey}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return null;
}

/** 流式计算存储对象 SHA-256；登记时的可选步骤 */
export async function sha256OfStorageObject(config: FileStorageConfigRow, objectKey: string): Promise<string> {
  const { stream } = await readStoredFile(
    {
      objectKey,
      bucketName: extractBucketName(config),
      provider: config.provider,
      mimeType: null,
      originalName: path.basename(objectKey),
    },
    config,
  );
  const hash = createHash('sha256');
  for await (const part of Readable.fromWeb(stream as Parameters<typeof Readable.fromWeb>[0]))
    hash.update(part as Buffer);
  return hash.digest('hex');
}
