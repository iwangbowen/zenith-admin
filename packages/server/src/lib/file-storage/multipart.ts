import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import type * as QiniuTypes from 'qiniu';
import type { FileStorageConfigRow } from '../../db/schema';
import { httpDelete, httpPost, httpPut } from '../http-client';
import {
  assertObsOk,
  createAzureBlobClient,
  createBosClient,
  createCosClient,
  createKodoUploader,
  createObsClient,
  createOssClient,
  createS3Client,
  loadQiniu,
  loadS3,
  makeAzureBlockId,
  resolveObjectAcl,
  uploadContentDisposition,
  type BosMultipartClient,
  type ObsMultipartClient,
  type OssMultipartClient,
  type UploadObjectMetadata,
} from './clients';
import type { DirectUploadTarget } from './access-url';

const kodoZones = new Map<string, Promise<QiniuTypes.conf.Zone>>();

// ─── 云原生分片上传（multipart）驱动 ────────────────────────────────────────────

export interface MultipartUploadPart {
  /** 分片号，从 1 计 */
  partNumber: number;
  etag: string;
}

/** 各对象存储原生 multipart 的统一抽象；返回 null 的 provider 走本地暂存合并路径 */
export interface MultipartDriver {
  init(config: FileStorageConfigRow, objectKey: string, metadata: UploadObjectMetadata): Promise<string>;
  uploadPart(
    config: FileStorageConfigRow,
    objectKey: string,
    uploadId: string,
    partNumber: number,
    body: Buffer,
  ): Promise<string>;
  complete(
    config: FileStorageConfigRow,
    objectKey: string,
    uploadId: string,
    parts: MultipartUploadPart[],
    metadata: UploadObjectMetadata,
  ): Promise<void>;
  abort(config: FileStorageConfigRow, objectKey: string, uploadId: string): Promise<void>;
}

function sortMultipartParts(parts: MultipartUploadPart[]) {
  return [...parts].sort((a, b) => a.partNumber - b.partNumber);
}

const s3MultipartDriver: MultipartDriver = {
  async init(config, objectKey, metadata) {
    const { mimeType } = metadata;
    const disposition = uploadContentDisposition(metadata);
    const client = createS3Client(config);
    const objectAcl = resolveObjectAcl(config);
    const { CreateMultipartUploadCommand } = loadS3();
    const res = await client.send(
      new CreateMultipartUploadCommand({
        Bucket: config.s3Bucket!,
        Key: objectKey,
        ...(mimeType ? { ContentType: mimeType } : {}),
        ...(disposition ? { ContentDisposition: disposition } : {}),
        ...(objectAcl ? { ACL: objectAcl } : {}),
      }),
    );
    if (!res.UploadId) throw new Error('S3 初始化分片上传失败：未返回 UploadId');
    return res.UploadId;
  },
  async uploadPart(config, objectKey, uploadId, partNumber, body) {
    const client = createS3Client(config);
    const { UploadPartCommand } = loadS3();
    const res = await client.send(
      new UploadPartCommand({
        Bucket: config.s3Bucket!,
        Key: objectKey,
        UploadId: uploadId,
        PartNumber: partNumber,
        Body: body,
        ContentLength: body.length,
      }),
    );
    if (!res.ETag) throw new Error('S3 分片上传失败：未返回 ETag');
    return res.ETag;
  },
  async complete(config, objectKey, uploadId, parts) {
    const client = createS3Client(config);
    const { CompleteMultipartUploadCommand } = loadS3();
    await client.send(
      new CompleteMultipartUploadCommand({
        Bucket: config.s3Bucket!,
        Key: objectKey,
        UploadId: uploadId,
        MultipartUpload: { Parts: sortMultipartParts(parts).map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })) },
      }),
    );
  },
  async abort(config, objectKey, uploadId) {
    const client = createS3Client(config);
    const { AbortMultipartUploadCommand } = loadS3();
    await client.send(
      new AbortMultipartUploadCommand({
        Bucket: config.s3Bucket!,
        Key: objectKey,
        UploadId: uploadId,
      }),
    );
  },
};

const ossMultipartDriver: MultipartDriver = {
  async init(config, objectKey, metadata) {
    const { mimeType } = metadata;
    const disposition = uploadContentDisposition(metadata);
    const client = createOssClient(config) as unknown as OssMultipartClient;
    const objectAcl = resolveObjectAcl(config);
    const options = {
      ...(mimeType ? { mime: mimeType } : {}),
      headers: {
        ...(objectAcl ? { 'x-oss-object-acl': objectAcl } : {}),
        ...(disposition ? { 'Content-Disposition': disposition } : {}),
      },
    };
    const res = await client.initMultipartUpload(objectKey, options);
    if (!res.uploadId) throw new Error('OSS 初始化分片上传失败：未返回 uploadId');
    return res.uploadId;
  },
  async uploadPart(config, objectKey, uploadId, partNumber, body) {
    const client = createOssClient(config) as unknown as OssMultipartClient;
    const res = await client._uploadPart(objectKey, uploadId, partNumber, {
      size: body.length,
      stream: Readable.from(body),
    });
    if (!res.etag) throw new Error('OSS 分片上传失败：未返回 ETag');
    return res.etag;
  },
  async complete(config, objectKey, uploadId, parts) {
    const client = createOssClient(config) as unknown as OssMultipartClient;
    await client.completeMultipartUpload(
      objectKey,
      uploadId,
      sortMultipartParts(parts).map((p) => ({ number: p.partNumber, etag: p.etag })),
    );
  },
  async abort(config, objectKey, uploadId) {
    const client = createOssClient(config) as unknown as OssMultipartClient;
    await client.abortMultipartUpload(objectKey, uploadId);
  },
};

const cosMultipartDriver: MultipartDriver = {
  async init(config, objectKey, metadata) {
    const { mimeType } = metadata;
    const disposition = uploadContentDisposition(metadata);
    const cos = createCosClient(config);
    const objectAcl = resolveObjectAcl(config);
    // COS 对象级 ACL 不支持 public-read-write（service 层已钳制，此处类型收窄兜底）
    const cosAcl = objectAcl === 'public-read-write' ? null : objectAcl;
    const res = await cos.multipartInit({
      Bucket: config.cosBucket!,
      Region: config.cosRegion!,
      Key: objectKey,
      ...(mimeType ? { ContentType: mimeType } : {}),
      ...(disposition ? { ContentDisposition: disposition } : {}),
      ...(cosAcl ? { ACL: cosAcl } : {}),
    });
    if (!res.UploadId) throw new Error('COS 初始化分片上传失败：未返回 UploadId');
    return res.UploadId;
  },
  async uploadPart(config, objectKey, uploadId, partNumber, body) {
    const cos = createCosClient(config);
    const res = await cos.multipartUpload({
      Bucket: config.cosBucket!,
      Region: config.cosRegion!,
      Key: objectKey,
      UploadId: uploadId,
      PartNumber: partNumber,
      Body: body,
      ContentLength: body.length,
    });
    if (!res.ETag) throw new Error('COS 分片上传失败：未返回 ETag');
    return res.ETag;
  },
  async complete(config, objectKey, uploadId, parts) {
    const cos = createCosClient(config);
    await cos.multipartComplete({
      Bucket: config.cosBucket!,
      Region: config.cosRegion!,
      Key: objectKey,
      UploadId: uploadId,
      Parts: sortMultipartParts(parts).map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
    });
  },
  async abort(config, objectKey, uploadId) {
    const cos = createCosClient(config);
    await cos.multipartAbort({
      Bucket: config.cosBucket!,
      Region: config.cosRegion!,
      Key: objectKey,
      UploadId: uploadId,
    });
  },
};

const obsMultipartDriver: MultipartDriver = {
  async init(config, objectKey, metadata) {
    const { mimeType } = metadata;
    const disposition = uploadContentDisposition(metadata);
    const obs = createObsClient(config) as ObsMultipartClient;
    const objectAcl = resolveObjectAcl(config);
    const result = assertObsOk(
      await obs.initiateMultipartUpload({
        Bucket: config.obsBucket!,
        Key: objectKey,
        ...(mimeType ? { ContentType: mimeType } : {}),
        ...(disposition ? { ContentDisposition: disposition } : {}),
        ...(objectAcl ? { ACL: objectAcl } : {}),
      }),
      '初始化分片上传',
    );
    if (!result.UploadId) throw new Error('OBS 初始化分片上传失败：未返回 UploadId');
    return result.UploadId;
  },
  async uploadPart(config, objectKey, uploadId, partNumber, body) {
    const obs = createObsClient(config) as ObsMultipartClient;
    const result = assertObsOk(
      await obs.uploadPart({
        Bucket: config.obsBucket!,
        Key: objectKey,
        UploadId: uploadId,
        PartNumber: partNumber,
        Body: body,
      }),
      '上传分片',
    );
    if (!result.ETag) throw new Error('OBS 分片上传失败：未返回 ETag');
    return result.ETag;
  },
  async complete(config, objectKey, uploadId, parts) {
    const obs = createObsClient(config) as ObsMultipartClient;
    assertObsOk(
      await obs.completeMultipartUpload({
        Bucket: config.obsBucket!,
        Key: objectKey,
        UploadId: uploadId,
        Parts: sortMultipartParts(parts).map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
      }),
      '完成分片上传',
    );
  },
  async abort(config, objectKey, uploadId) {
    const obs = createObsClient(config) as ObsMultipartClient;
    assertObsOk(
      await obs.abortMultipartUpload({
        Bucket: config.obsBucket!,
        Key: objectKey,
        UploadId: uploadId,
      }),
      '中止分片上传',
    );
  },
};

async function kodoMultipartContext(config: FileStorageConfigRow, objectKey: string) {
  const { mac, conf } = createKodoUploader(config);
  const qiniu = loadQiniu();
  const token = new qiniu.rs.PutPolicy({ scope: `${config.kodoBucket!}:${objectKey}`, expires: 3600 }).uploadToken(mac);
  const getZoneInfo = (
    qiniu.zone as unknown as {
      getZoneInfo: (
        accessKey: string,
        bucket: string,
        callback: (err: Error | null, result: QiniuTypes.conf.Zone) => void,
      ) => void;
    }
  ).getZoneInfo;
  const zoneKey = `${config.kodoAccessKey}:${config.kodoBucket}`;
  let zonePromise = kodoZones.get(zoneKey);
  if (!zonePromise && !conf.zone) {
    zonePromise = new Promise<QiniuTypes.conf.Zone>((resolve, reject) => {
      getZoneInfo(config.kodoAccessKey!, config.kodoBucket!, (err, result) => (err ? reject(err) : resolve(result)));
    });
    kodoZones.set(zoneKey, zonePromise);
    void zonePromise.catch(() => kodoZones.delete(zoneKey));
  }
  const zone = conf.zone ?? (await zonePromise!);
  const host = zone.srcUpHosts[0];
  if (!host) throw new Error('七牛云未返回上传域名');
  const base = `https://${host}/buckets/${encodeURIComponent(config.kodoBucket!)}/objects/${Buffer.from(objectKey).toString('base64url')}/uploads`;
  return { token, base };
}

const KODO_MULTIPART_TIMEOUT_MS = 2 * 60_000;

async function kodoMultipartRequest<T>(
  url: string,
  token: string,
  method: 'POST' | 'PUT' | 'DELETE',
  body?: unknown,
): Promise<T> {
  const options = {
    headers: {
      Authorization: `UpToken ${token}`,
      'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json',
      ...(Buffer.isBuffer(body) ? { 'Content-MD5': createHash('md5').update(body).digest('base64') } : {}),
    },
    timeout: KODO_MULTIPART_TIMEOUT_MS,
    httpLog: { logRequestBody: false, logResponseBody: false },
  };
  const postBody =
    typeof body === 'string' || Buffer.isBuffer(body)
      ? (body as unknown as BodyInit)
      : (body as Record<string, unknown> | undefined);
  const response =
    method === 'POST'
      ? await httpPost(url, postBody, options)
      : method === 'PUT'
        ? await httpPut(url, body as unknown as BodyInit, options)
        : await httpDelete(url, options);
  if (!response.ok) throw new Error(`七牛云分片请求失败：HTTP ${response.status}`);
  if (response.status === 204) return undefined as T;
  return response.json<T>();
}

const kodoMultipartDriver: MultipartDriver = {
  async init(config, objectKey) {
    const { base, token } = await kodoMultipartContext(config, objectKey);
    const result = await kodoMultipartRequest<{ uploadId: string }>(base, token, 'POST', '');
    if (!result.uploadId) throw new Error('七牛云初始化分片上传未返回 uploadId');
    return result.uploadId;
  },
  async uploadPart(config, objectKey, uploadId, partNumber, body) {
    const { base, token } = await kodoMultipartContext(config, objectKey);
    const result = await kodoMultipartRequest<{ etag?: string }>(
      `${base}/${encodeURIComponent(uploadId)}/${partNumber}`,
      token,
      'PUT',
      body,
    );
    if (!result.etag) throw new Error('七牛云分片上传未返回 ETag');
    return result.etag;
  },
  async complete(config, objectKey, uploadId, parts, metadata) {
    const { base, token } = await kodoMultipartContext(config, objectKey);
    await kodoMultipartRequest(`${base}/${encodeURIComponent(uploadId)}`, token, 'POST', {
      mimeType: metadata.mimeType ?? 'application/octet-stream',
      contentDisposition: uploadContentDisposition(metadata),
      parts: sortMultipartParts(parts).map((part) => ({ partNumber: part.partNumber, etag: part.etag })),
    });
  },
  async abort(config, objectKey, uploadId) {
    const { base, token } = await kodoMultipartContext(config, objectKey);
    await kodoMultipartRequest(`${base}/${encodeURIComponent(uploadId)}`, token, 'DELETE');
  },
};

/** 七牛云按对象签发上传凭证，分片 API 返回的 ETag 在响应 JSON 中。 */
export async function createKodoDirectPartTarget(
  config: FileStorageConfigRow,
  objectKey: string,
  uploadId: string,
  partNumber: number,
  expirySeconds: number,
): Promise<DirectUploadTarget> {
  const { base, token } = await kodoMultipartContext(config, objectKey);
  return {
    url: `${base}/${encodeURIComponent(uploadId)}/${partNumber}`,
    method: 'PUT',
    headers: { Authorization: `UpToken ${token}`, 'Content-Type': 'application/octet-stream' },
    expiresAt: new Date(Date.now() + Math.min(expirySeconds, 3600) * 1000),
  };
}

const azureMultipartDriver: MultipartDriver = {
  async init(_config, objectKey) {
    return objectKey;
  },
  async uploadPart(config, objectKey, _uploadId, partNumber, body) {
    const containerClient = createAzureBlobClient(config);
    const blockId = makeAzureBlockId(partNumber);
    await containerClient.getBlockBlobClient(objectKey).stageBlock(blockId, body, body.length);
    return blockId;
  },
  async complete(config, objectKey, _uploadId, parts, metadata) {
    const containerClient = createAzureBlobClient(config);
    await containerClient.getBlockBlobClient(objectKey).commitBlockList(
      sortMultipartParts(parts).map((p) => p.etag),
      {
        blobHTTPHeaders: {
          blobContentType: metadata.mimeType ?? 'application/octet-stream',
          blobContentDisposition: uploadContentDisposition(metadata),
        },
      },
    );
  },
  async abort() {
    // Azure staged blocks have no explicit abort API; uncommitted blocks expire automatically.
  },
};

const bosMultipartDriver: MultipartDriver = {
  async init(config, objectKey, metadata) {
    const { mimeType } = metadata;
    const disposition = uploadContentDisposition(metadata);
    const client = createBosClient(config) as unknown as BosMultipartClient;
    const objectAcl = resolveObjectAcl(config);
    const res = await client.initiateMultipartUpload(config.bosBucket!, objectKey, {
      'Content-Type': mimeType ?? 'application/octet-stream',
      ...(disposition ? { 'Content-Disposition': disposition } : {}),
      ...(objectAcl ? { 'x-bce-acl': objectAcl } : {}),
    });
    if (!res.body?.uploadId) throw new Error('BOS 初始化分片上传失败：未返回 uploadId');
    return res.body.uploadId;
  },
  async uploadPart(config, objectKey, uploadId, partNumber, body) {
    const client = createBosClient(config) as unknown as BosMultipartClient;
    const res = await client.uploadPartFromDataUrl(
      config.bosBucket!,
      objectKey,
      uploadId,
      partNumber,
      body.length,
      body.toString('base64'),
    );
    if (!res.http_headers?.etag) throw new Error('BOS 分片上传失败：未返回 ETag');
    return res.http_headers.etag;
  },
  async complete(config, objectKey, uploadId, parts) {
    const client = createBosClient(config) as unknown as BosMultipartClient;
    await client.completeMultipartUpload(
      config.bosBucket!,
      objectKey,
      uploadId,
      sortMultipartParts(parts).map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
    );
  },
  async abort(config, objectKey, uploadId) {
    const client = createBosClient(config) as unknown as BosMultipartClient;
    await client.abortMultipartUpload(config.bosBucket!, objectKey, uploadId);
  },
};

/**
 * 返回指定 provider 的原生 multipart 驱动；返回 null 表示该 provider 走本地暂存 + 流式合并路径。
 * 当前已接入：oss / s3 / cos / obs / azure / bos；Kodo 的服务端中转仍使用本地暂存。
 */
export function getMultipartDriver(provider: FileStorageConfigRow['provider']): MultipartDriver | null {
  switch (provider) {
    case 'oss':
      return ossMultipartDriver;
    case 's3':
      return s3MultipartDriver;
    case 'cos':
      return cosMultipartDriver;
    case 'obs':
      return obsMultipartDriver;
    case 'azure':
      return azureMultipartDriver;
    case 'bos':
      return bosMultipartDriver;
    default:
      return null;
  }
}

export function getDirectMultipartDriver(provider: FileStorageConfigRow['provider']): MultipartDriver | null {
  return provider === 'kodo' ? kodoMultipartDriver : getMultipartDriver(provider);
}
