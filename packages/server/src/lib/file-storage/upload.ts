import type OSS from 'ali-oss';
import { promises as fs, createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import type { FileStorageConfigRow } from '../../db/schema';
import { HTTPException } from 'hono/http-exception';
import {
  buildObjectKey,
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
  setKodoContentDisposition,
  sftpOperation,
  uploadContentDisposition,
  type BosStreamClient,
  type UploadObjectMetadata,
} from './clients';
import { deleteObjectByConfig } from './objects';
import { extractBucketName } from './access-url';

/** 将 Web API ReadableStream 转换为 Node.js Readable，绕过 DOM/Node 类型不兼容问题 */
function toNodeReadable(stream: ReadableStream<Uint8Array>): Readable {
  return Readable.fromWeb(stream as unknown as Parameters<typeof Readable.fromWeb>[0]);
}

interface UploadObjectInput extends UploadObjectMetadata {
  objectKey: string;
  stream: Readable;
  size: number;
}

/**
 * 将云厂商「拒绝设置对象 ACL」的已知错误映射为友好业务错误，其余原样返回。
 * 覆盖：阿里云 OSS 阻止公共访问（ecCode 0016-00000901）、AWS S3 桶禁用 ACL（Bucket owner enforced）。
 */
export function mapObjectAclError(err: unknown): unknown {
  const message = String((err as { message?: unknown })?.message ?? '');
  const name = String((err as { name?: unknown })?.name ?? '');
  const code = String((err as { code?: unknown })?.code ?? '');
  if (message.includes('Put public object acl is not allowed') || message.includes('BlockPublicAcls')) {
    return new HTTPException(400, {
      message:
        'Bucket 已开启「阻止公共访问」防护，禁止上传公共读/公共读写文件；请在云控制台关闭该防护，或将文件配置的读写权限改为「私有 / 继承 Bucket」',
    });
  }
  if (name === 'AccessControlListNotSupported' || code === 'AccessControlListNotSupported') {
    return new HTTPException(400, {
      message:
        '目标桶已禁用 ACL（Object Ownership 为 Bucket owner enforced），无法按对象设置读写权限；请在桶设置中启用 ACL，或将文件配置的读写权限改为「继承 Bucket」',
    });
  }
  return err;
}

/** 按存储配置上传一个对象（参数化 objectKey + Node 流），供简单上传与分片合并复用 */
export async function uploadObjectByConfig(config: FileStorageConfigRow, input: UploadObjectInput): Promise<void> {
  try {
    await doUploadObjectByConfig(config, input);
  } catch (err) {
    throw mapObjectAclError(err);
  }
}

async function doUploadObjectByConfig(config: FileStorageConfigRow, input: UploadObjectInput): Promise<void> {
  const { objectKey, stream, size, mimeType } = input;
  const objectAcl = resolveObjectAcl(config);
  const disposition = uploadContentDisposition(input);

  if (config.provider === 'local') {
    const rootPath = resolveLocalRoot(config);
    const targetPath = path.join(rootPath, ...objectKey.split('/'));
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await pipeline(stream, createWriteStream(targetPath));
  } else if (config.provider === 'oss') {
    const client = createOssClient(config);
    await client.putStream(objectKey, stream, {
      contentLength: size,
      ...(mimeType ? { mime: mimeType } : {}),
      headers: {
        ...(objectAcl ? { 'x-oss-object-acl': objectAcl } : {}),
        ...(disposition ? { 'Content-Disposition': disposition } : {}),
      },
    } as unknown as OSS.PutStreamOptions);
  } else if (config.provider === 's3') {
    const client = createS3Client(config);
    const { PutObjectCommand } = loadS3();
    await client.send(
      new PutObjectCommand({
        Bucket: config.s3Bucket!,
        Key: objectKey,
        Body: stream,
        ContentLength: size,
        ...(mimeType ? { ContentType: mimeType } : {}),
        ...(disposition ? { ContentDisposition: disposition } : {}),
        ...(objectAcl ? { ACL: objectAcl } : {}),
      }),
    );
  } else if (config.provider === 'cos') {
    const cos = createCosClient(config);
    // COS 对象级 ACL 不支持 public-read-write（service 层已钳制，此处类型收窄兜底）
    const cosAcl = objectAcl === 'public-read-write' ? null : objectAcl;
    await new Promise<void>((resolve, reject) => {
      cos.putObject(
        {
          Bucket: config.cosBucket!,
          Region: config.cosRegion!,
          Key: objectKey,
          Body: stream,
          ContentLength: size,
          ...(mimeType ? { ContentType: mimeType } : {}),
          ...(disposition ? { ContentDisposition: disposition } : {}),
          ...(cosAcl ? { ACL: cosAcl } : {}),
        },
        (err) => {
          if (err) reject(new Error(String(err.message ?? err)));
          else resolve();
        },
      );
    });
  } else if (config.provider === 'obs') {
    const obs = createObsClient(config);
    await new Promise<void>((resolve, reject) => {
      obs.putObject(
        {
          Bucket: config.obsBucket!,
          Key: objectKey,
          Body: stream,
          ContentLength: size,
          ...(mimeType ? { ContentType: mimeType } : {}),
          ...(disposition ? { ContentDisposition: disposition } : {}),
          ...(objectAcl ? { ACL: objectAcl } : {}),
        },
        (err) => {
          if (err) reject(new Error(String((err as { message?: string }).message ?? JSON.stringify(err))));
          else resolve();
        },
      );
    });
  } else if (config.provider === 'kodo') {
    const { uploadToken, formUploader } = createKodoUploader(config);
    const extra = new (loadQiniu().form_up.PutExtra)(input.originalName, undefined, mimeType);
    const uploaded = await formUploader.putStream(uploadToken, objectKey, stream, extra);
    if (!uploaded.ok()) throw new Error(`七牛云上传失败：HTTP ${uploaded.resp.statusCode}`);
    if (disposition) {
      try {
        await setKodoContentDisposition(config, objectKey, disposition);
      } catch (error) {
        await deleteObjectByConfig(config, objectKey).catch(() => {});
        throw error;
      }
    }
  } else if (config.provider === 'bos') {
    const bosClient = createBosClient(config);
    await (bosClient as unknown as BosStreamClient).putObject(config.bosBucket!, objectKey, stream, {
      'Content-Type': mimeType || 'application/octet-stream',
      'Content-Length': size,
      ...(disposition ? { 'Content-Disposition': disposition } : {}),
      ...(objectAcl ? { 'x-bce-acl': objectAcl } : {}),
    });
  } else if (config.provider === 'azure') {
    const containerClient = createAzureBlobClient(config);
    const blockBlobClient = containerClient.getBlockBlobClient(objectKey);
    await blockBlobClient.uploadStream(stream, 4 * 1024 * 1024, 4, {
      blobHTTPHeaders: { blobContentType: mimeType, blobContentDisposition: disposition },
    });
  } else if (config.provider === 'sftp') {
    const remotePath = [config.sftpRootPath?.replace(/\/+$/, ''), ...objectKey.split('/')].filter(Boolean).join('/');
    await sftpOperation(config, async (client) => {
      const remoteDir = remotePath.substring(0, remotePath.lastIndexOf('/'));
      if (remoteDir) await client.mkdir(remoteDir, true);
      await client.put(stream, remotePath);
    });
  } else {
    throw new Error(`不支持的存储类型: ${config.provider}`);
  }
}

export async function uploadFileByConfig(config: FileStorageConfigRow, file: File) {
  const objectKey = buildObjectKey(file.name, config.basePath);
  const extension = path.extname(file.name).replace('.', '').toLowerCase() || undefined;
  const mimeType = file.type || undefined;
  const size = file.size;
  await uploadObjectByConfig(config, {
    objectKey,
    stream: toNodeReadable(file.stream()),
    size,
    mimeType,
    originalName: file.name,
  });
  const bucketName = extractBucketName(config);
  return { objectKey, size, mimeType, extension, bucketName };
}

/** 供分片上传复用：根据原始文件名构造 objectKey + 提取扩展名 */
export function buildUploadObjectKey(fileName: string, basePath?: string | null) {
  return {
    objectKey: buildObjectKey(fileName, basePath),
    extension: path.extname(fileName).replace('.', '').toLowerCase() || undefined,
  };
}
