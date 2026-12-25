import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileStorageConfigRow } from '../db/schema';
import {
  createDirectPartTarget,
  getBucketAccessInfo,
  getDirectMultipartDriver,
  setBucketAccessInfo,
  uploadObjectByConfig,
} from './file-storage';
import { httpPost, httpPut } from './http-client';

vi.mock('./http-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./http-client')>()),
  httpPost: vi.fn(),
  httpPut: vi.fn(),
}));

const accountKey = Buffer.alloc(32, 7).toString('base64');
const require = createRequire(import.meta.url);
const OssConstructor = require('ali-oss') as typeof import('ali-oss');
const CosConstructor = require('cos-nodejs-sdk-v5') as typeof import('cos-nodejs-sdk-v5');
const S3Sdk = require('@aws-sdk/client-s3') as typeof import('@aws-sdk/client-s3');
const AzureSdk = require('@azure/storage-blob') as typeof import('@azure/storage-blob');
const QiniuSdk = require('qiniu') as typeof import('qiniu');
const BosSdk = require('@baiducloud/sdk') as typeof import('@baiducloud/sdk');
const ObsConstructor = require('esdk-obs-nodejs') as new (...args: unknown[]) => Record<string, unknown>;

function config(provider: string, values: Record<string, unknown>): FileStorageConfigRow {
  return {
    provider,
    ossRegion: 'oss-cn-hangzhou',
    ossEndpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
    ossBucket: 'test-bucket',
    ossAccessKeyId: 'test-ak',
    ossAccessKeySecret: 'test-secret',
    s3Region: 'us-east-1',
    s3Bucket: 'test-bucket',
    s3AccessKeyId: 'test-ak',
    s3SecretAccessKey: 'test-secret',
    cosRegion: 'ap-shanghai',
    cosBucket: 'test-1250000000',
    cosSecretId: 'test-ak',
    cosSecretKey: 'test-secret',
    obsEndpoint: 'https://obs.cn-east-3.myhuaweicloud.com',
    obsBucket: 'test-bucket',
    obsAccessKeyId: 'test-ak',
    obsSecretAccessKey: 'test-secret',
    kodoAccessKey: 'test-ak',
    kodoSecretKey: 'test-secret',
    kodoBucket: 'test-bucket',
    kodoRegion: 'Zone_z0',
    bosEndpoint: 'https://bj.bcebos.com',
    bosBucket: 'test-bucket',
    bosAccessKeyId: 'test-ak',
    bosSecretAccessKey: 'test-secret',
    azureAccountName: 'testaccount',
    azureAccountKey: accountKey,
    azureContainerName: 'test-container',
    ...values,
  } as unknown as FileStorageConfigRow;
}

describe('createDirectPartTarget', () => {
  it.each([
    ['oss', { uploadId: 'oss-upload', partNumber: '3' }],
    ['s3', { uploadId: 's3-upload', partNumber: '3' }],
    ['cos', { uploadId: 'cos-upload', partNumber: '3' }],
    ['obs', { uploadId: 'obs-upload', partNumber: '3' }],
    ['bos', { uploadId: 'bos-upload', partNumber: '3' }],
  ] as const)('%s signs the upload id and part number into its PUT target', async (provider, params) => {
    const target = await createDirectPartTarget(config(provider, {}), 'uploads/file.bin', params.uploadId, 3, 600);
    const url = new URL(target.url);
    expect(target.method).toBe('PUT');
    expect(url.searchParams.get('uploadId')).toBe(params.uploadId);
    expect(url.searchParams.get('partNumber')).toBe('3');
    if (provider === 'cos') {
      expect(url.searchParams.get('q-url-param-list')).toContain('uploadid');
      expect(url.searchParams.get('q-url-param-list')).toContain('partnumber');
      expect(url.searchParams.get('q-signature')).toBeTruthy();
      expect(url.searchParams.get('sign')).toBeNull();
    }
    expect(target.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('uses a fixed Azure block id and a scoped Kodo upload token', async () => {
    const azure = await createDirectPartTarget(config('azure', {}), 'uploads/file.bin', 'azure-upload', 3, 600);
    const azureUrl = new URL(azure.url);
    expect(azureUrl.searchParams.get('comp')).toBe('block');
    expect(azureUrl.searchParams.get('blockid')).toBe(azure.partTag);
    expect(azure.headers?.['x-ms-version']).toBeTruthy();

    const kodo = await createDirectPartTarget(config('kodo', {}), 'uploads/file.bin', 'kodo-upload', 3, 600);
    expect(kodo.url).toContain('/uploads/kodo-upload/3');
    expect(kodo.headers?.Authorization).toMatch(/^UpToken /);
    expect(kodo.headers?.Authorization).not.toContain('test-secret');
  });
});

describe('original filename metadata', () => {
  const key = 'uploads/generated.pdf';
  const metadata = { originalName: '报告.pdf', mimeType: 'application/pdf' };
  const disposition = 'inline; filename="__.pdf"; filename*=UTF-8\'\'%E6%8A%A5%E5%91%8A.pdf';

  it('writes the Qiniu metadata using the management API after a regular upload', async () => {
    const upload = vi
      .spyOn(QiniuSdk.form_up.FormUploader.prototype, 'putStream')
      .mockResolvedValue({ ok: () => true } as never);
    const result = new Response(null, { status: 200 });
    vi.mocked(httpPost).mockResolvedValue({ ok: true, raw: result } as never);
    await uploadObjectByConfig(config('kodo', {}), {
      ...metadata,
      objectKey: key,
      stream: Readable.from('pdf'),
      size: 3,
    });
    expect(upload.mock.calls[0][3]).toMatchObject({ fname: metadata.originalName, mimeType: metadata.mimeType });
    const [url, , options] = vi.mocked(httpPost).mock.lastCall!;
    const endpoint = new URL(url);
    expect(endpoint.hostname).toBe('rs.qiniuapi.com');
    expect(endpoint.pathname).toContain(`/chgm/${QiniuSdk.util.encodedEntry('test-bucket', key)}/contentDisposition/`);
    expect(Buffer.from(endpoint.pathname.split('/').at(-1)!, 'base64url').toString()).toBe(disposition);
    expect(new Headers(options?.headers).get('authorization')).toMatch(/^Qiniu /);
    upload.mockRestore();
  });

  it('sets the Qiniu and Azure dispositions when completing browser multipart uploads', async () => {
    vi.mocked(httpPost).mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as never);
    const parts = [{ partNumber: 1, etag: 'part-1' }];
    await getDirectMultipartDriver('kodo')!.complete(config('kodo', {}), key, 'id', parts, metadata);
    expect(vi.mocked(httpPost).mock.lastCall?.[1]).toMatchObject({
      contentDisposition: disposition,
      mimeType: metadata.mimeType,
    });
    const commit = vi.spyOn(AzureSdk.BlockBlobClient.prototype, 'commitBlockList').mockResolvedValue({} as never);
    await getDirectMultipartDriver('azure')!.complete(config('azure', {}), key, 'id', parts, metadata);
    expect(commit).toHaveBeenCalledWith(['part-1'], {
      blobHTTPHeaders: { blobContentType: metadata.mimeType, blobContentDisposition: disposition },
    });
    commit.mockRestore();
  });

  it('bounds Qiniu multipart upload requests with an explicit timeout', async () => {
    vi.mocked(httpPut).mockResolvedValue({ ok: true, status: 200, json: async () => ({ etag: 'etag-1' }) } as never);
    const etag = await getDirectMultipartDriver('kodo')!.uploadPart(
      config('kodo', {}),
      'uploads/file.bin',
      'id',
      1,
      Buffer.from('part'),
    );
    expect(etag).toBe('etag-1');
    const [, , options] = vi.mocked(httpPut).mock.lastCall!;
    expect(options).toMatchObject({ timeout: 120_000 });
  });

  it('passes BOS disposition to the SDK as an actual multipart request header', async () => {
    const sdk = BosSdk.BosClient.prototype as unknown as {
      sendRequest(method: string, data: unknown): Promise<unknown>;
    };
    const send = vi.spyOn(sdk, 'sendRequest').mockResolvedValue({ body: { uploadId: 'id' } });
    await getDirectMultipartDriver('bos')!.init(config('bos', {}), key, metadata);
    expect(send).toHaveBeenCalledWith(
      'POST',
      expect.objectContaining({
        headers: expect.objectContaining({
          'Content-Type': metadata.mimeType,
          'Content-Disposition': disposition,
        }),
      }),
    );
    send.mockRestore();
  });
});

describe('OSS bucket public access probing', () => {
  it('reads BlockPublicAccess from the dedicated publicAccessBlock subresource', async () => {
    const getBucketInfo = vi.spyOn(OssConstructor.prototype, 'getBucketInfo').mockResolvedValue({
      bucket: { AccessControlList: { Grant: 'public-read' } },
    } as never);
    const requestPrototype = OssConstructor.prototype as unknown as {
      request: (params: Record<string, unknown>) => Promise<{ data?: Buffer }>;
    };
    const request = vi.spyOn(requestPrototype, 'request').mockImplementation(async (params) => {
      expect(params).toMatchObject({ method: 'GET' });
      if (params.subres === 'policyStatus') {
        return { data: Buffer.from('<PolicyStatus><IsPublic>false</IsPublic></PolicyStatus>') };
      }
      expect(params.subres).toBe('publicAccessBlock');
      if (!params.bucket) {
        return {
          data: Buffer.from(
            '<PublicAccessBlockConfiguration><BlockPublicAccess>false</BlockPublicAccess></PublicAccessBlockConfiguration>',
          ),
        };
      }
      return {
        data: Buffer.from(
          '<PublicAccessBlockConfiguration><BlockPublicAccess>true</BlockPublicAccess></PublicAccessBlockConfiguration>',
        ),
      };
    });

    const result = await getBucketAccessInfo(
      config('oss', {
        ossBucket: 'demo-bucket',
      }),
    );

    expect(getBucketInfo).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject({
      bucketAcl: 'public-read',
      blockPublicAccess: true,
      policyPublic: false,
      publicStatus: null,
      accountBlockPublicAccess: false,
      effectivePublic: false,
    });
  });
});

describe('OSS public Bucket ACL guard', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  function mockOssAccess(accountBlockPublicAccess: boolean, bucketBlockPublicAccess: boolean) {
    vi.spyOn(OssConstructor.prototype, 'getBucketInfo').mockResolvedValue({
      bucket: { AccessControlList: { Grant: 'private' } },
    } as never);
    const requestPrototype = OssConstructor.prototype as unknown as {
      request: (params: Record<string, unknown>) => Promise<{ data?: Buffer }>;
    };
    return vi.spyOn(requestPrototype, 'request').mockImplementation(async (params) => {
      if (!params.bucket) {
        return {
          data: Buffer.from(
            `<PublicAccessBlockConfiguration><BlockPublicAccess>${accountBlockPublicAccess}</BlockPublicAccess></PublicAccessBlockConfiguration>`,
          ),
        };
      }
      if (params.subres === 'policyStatus') {
        return { data: Buffer.from('<PolicyStatus><IsPublic>false</IsPublic></PolicyStatus>') };
      }
      expect(params.subres).toBe('publicAccessBlock');
      return {
        data: Buffer.from(
          `<PublicAccessBlockConfiguration><BlockPublicAccess>${bucketBlockPublicAccess}</BlockPublicAccess></PublicAccessBlockConfiguration>`,
        ),
      };
    });
  }

  it('rejects a public ACL before OSS when Bucket-level BPA is enabled', async () => {
    const request = mockOssAccess(false, true);
    const putBucketACL = vi.spyOn(OssConstructor.prototype, 'putBucketACL').mockResolvedValue(undefined as never);

    await expect(setBucketAccessInfo(config('oss', {}), { acl: 'public-read' })).rejects.toThrow(
      '请先关闭阿里云 OSS Bucket 的阻止公共访问，再设置公共 ACL',
    );
    expect(request).toHaveBeenCalled();
    expect(putBucketACL).not.toHaveBeenCalled();
  });

  it('rejects a public ACL when account-level BPA is enabled', async () => {
    mockOssAccess(true, false);
    const putBucketACL = vi.spyOn(OssConstructor.prototype, 'putBucketACL').mockResolvedValue(undefined as never);

    await expect(setBucketAccessInfo(config('oss', {}), { acl: 'public-read' })).rejects.toThrow(
      '账号级阻止公共访问已开启，无法设置公共 ACL',
    );
    expect(putBucketACL).not.toHaveBeenCalled();
  });
});

describe('OBS bucket public access probing', () => {
  it('reads BPA and the provider public status instead of treating ACL as the whole truth', async () => {
    type ObsCallback = (err: unknown, data?: { InterfaceResult?: Record<string, unknown> }) => void;
    const prototype = ObsConstructor.prototype as unknown as Record<
      string,
      (params: Record<string, unknown>, cb: ObsCallback) => void
    >;
    vi.spyOn(prototype, 'getBucketAcl').mockImplementation((_params, cb) => {
      cb(null, { InterfaceResult: { AccessControlList: { Grants: [] } } });
    });
    vi.spyOn(prototype, 'getBucketPublicAccessBlock').mockImplementation((_params, cb) => {
      cb(null, { InterfaceResult: { PublicAccessBlockConfiguration: { BlockPublicAcls: true } } });
    });
    vi.spyOn(prototype, 'getBucketPolicyPublicStatus').mockImplementation((_params, cb) => {
      cb(null, { InterfaceResult: { IsPublic: true } });
    });
    vi.spyOn(prototype, 'getBucketPublicStatus').mockImplementation((_params, cb) => {
      cb(null, { InterfaceResult: { IsPublic: false } });
    });

    const result = await getBucketAccessInfo(config('obs', {}));

    expect(result).toMatchObject({
      bucketAcl: 'private',
      blockPublicAccess: true,
      policyPublic: true,
      publicStatus: false,
      effectivePublic: false,
    });
  });
});

describe('COS multipart authorization', () => {
  it('signs multipart uploadId and partNumber as query parameters', async () => {
    const getObjectUrl = vi.spyOn(CosConstructor.prototype, 'getObjectUrl').mockImplementation((params, callback) => {
      const url =
        'https://test-1250000000.cos.ap-shanghai.myqcloud.com/uploads/file.bin?' +
        new URLSearchParams(params.Query as Record<string, string>).toString();
      callback?.(null as never, { Url: url } as never);
      return url as never;
    });
    const getAuth = vi
      .spyOn(CosConstructor.prototype, 'getAuth')
      .mockReturnValue('q-sign-algorithm=sha1&q-url-param-list=partnumber%3Buploadid&q-signature=signature');

    const target = await createDirectPartTarget(config('cos', {}), 'uploads/file.bin', 'cos-upload', 3, 600);
    const url = new URL(target.url);

    expect(url.searchParams.get('uploadId')).toBe('cos-upload');
    expect(url.searchParams.get('partNumber')).toBe('3');
    expect(url.searchParams.get('q-signature')).toBe('signature');
    expect(getObjectUrl).toHaveBeenCalledWith(
      expect.objectContaining({ Sign: false, Query: { uploadId: 'cos-upload', partNumber: '3' } }),
      expect.any(Function),
    );
    expect(getAuth).toHaveBeenCalledWith(
      expect.objectContaining({ Method: 'PUT', Query: { uploadId: 'cos-upload', partNumber: '3' } }),
    );
  });
});

describe('S3 public bucket ACL detection', () => {
  it('reports Bucket owner enforced without attempting a public ACL write', async () => {
    const send = vi.spyOn(S3Sdk.S3Client.prototype, 'send').mockImplementation(async (command: unknown) => {
      if (command instanceof S3Sdk.GetBucketOwnershipControlsCommand) {
        return { OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] } } as never;
      }
      return {} as never;
    });
    await expect(setBucketAccessInfo(config('s3', {}), { acl: 'public-read-write' })).rejects.toThrow(
      'Bucket owner enforced',
    );
    expect(send.mock.calls.some(([command]) => command instanceof S3Sdk.PutBucketAclCommand)).toBe(false);
  });

  it('reports an S3-compatible endpoint without bucket ACL operations', async () => {
    vi.spyOn(S3Sdk.S3Client.prototype, 'send').mockRejectedValue(
      Object.assign(new Error(), { name: 'NotImplemented' }),
    );
    await expect(getBucketAccessInfo(config('s3', {}))).resolves.toMatchObject({
      bucketAcl: null,
      aclUnavailableReason: '当前 S3 端点不支持 Bucket ACL。',
    });
  });

  it('treats FULL_CONTROL as both public read and public write', async () => {
    vi.spyOn(S3Sdk.S3Client.prototype, 'send').mockImplementation(async (command: unknown) => {
      if ((command as { constructor: { name: string } }).constructor.name === 'GetBucketAclCommand') {
        return {
          Grants: [
            {
              Permission: 'FULL_CONTROL',
              Grantee: { URI: 'http://acs.amazonaws.com/groups/global/AllUsers' },
            },
          ],
        } as never;
      }
      return {
        PublicAccessBlockConfiguration: {
          BlockPublicAcls: false,
          IgnorePublicAcls: false,
          BlockPublicPolicy: false,
          RestrictPublicBuckets: false,
        },
      } as never;
    });

    const result = await getBucketAccessInfo(config('s3', {}));

    expect(result).toMatchObject({ bucketAcl: 'public-read-write', effectivePublic: true, blockPublicAccess: false });
  });

  it('does not classify a public write-only grant as public read', async () => {
    vi.spyOn(S3Sdk.S3Client.prototype, 'send').mockImplementation(async (command: unknown) => {
      if ((command as { constructor: { name: string } }).constructor.name === 'GetBucketAclCommand') {
        return {
          Grants: [
            {
              Permission: 'WRITE',
              Grantee: { URI: 'http://acs.amazonaws.com/groups/global/AllUsers' },
            },
          ],
        } as never;
      }
      return {
        PublicAccessBlockConfiguration: {
          BlockPublicAcls: false,
          IgnorePublicAcls: false,
          BlockPublicPolicy: false,
          RestrictPublicBuckets: false,
        },
      } as never;
    });

    const result = await getBucketAccessInfo(config('s3', {}));

    expect(result).toMatchObject({ bucketAcl: null, effectivePublic: false, blockPublicAccess: false });
  });
});

describe('Azure container access levels', () => {
  it('sets container read access and retains stored access policies', async () => {
    const signedIdentifiers = [{ id: 'existing-policy', accessPolicy: { permissions: 'r' } }];
    vi.spyOn(AzureSdk.ContainerClient.prototype, 'getAccessPolicy').mockResolvedValue({ signedIdentifiers } as never);
    vi.spyOn(AzureSdk.ContainerClient.prototype, 'getProperties').mockResolvedValue({
      blobPublicAccess: 'container',
    } as never);
    const update = vi.spyOn(AzureSdk.ContainerClient.prototype, 'setAccessPolicy').mockResolvedValue({} as never);

    const result = await setBucketAccessInfo(config('azure', {}), { azurePublicAccess: 'container' });

    expect(update).toHaveBeenCalledWith('container', signedIdentifiers);
    expect(result).toMatchObject({ azurePublicAccess: 'container', bucketAcl: 'public-read', effectivePublic: true });
  });
});
