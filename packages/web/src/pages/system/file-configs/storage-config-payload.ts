import type {
  CreateFileStorageConfigInput,
  FileStorageConfig,
  FileStorageProvider,
  UpdateFileStorageConfigInput,
} from '@zenith/shared/platform';
import { PRESIGNED_EXPIRY_DEFAULT_SECONDS } from '@zenith/shared/platform';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';

export type FileStorageConfigFormValues = UpdateFileStorageConfigInput;

export function normalizeOptional(value?: string): string {
  return value?.trim() ?? '';
}

/** 各 provider 公共的基础字段（objectAcl 与专属凭据字段由各分支自行补充） */
export function baseStorageFields(values: FileStorageConfigFormValues, isDefault: boolean) {
  return {
    name: values.name?.trim() ?? '',
    status: values.status ?? 'enabled',
    isDefault,
    basePath: normalizeOptional(values.basePath),
    accessStrategy: values.accessStrategy ?? 'proxy',
    uploadMode: values.uploadMode ?? 'server-proxy',
    publicBaseUrl: normalizeOptional(values.publicBaseUrl),
    presignedExpirySeconds: values.presignedExpirySeconds ?? PRESIGNED_EXPIRY_DEFAULT_SECONDS,
  };
}

export function buildPayload(
  provider: FileStorageProvider,
  isDefault: boolean,
  values: FileStorageConfigFormValues,
): CreateFileStorageConfigInput {
  if (provider === 'local') {
    return {
      ...baseStorageFields(values, isDefault),
      provider,
      objectAcl: 'default',
      localRootPath: normalizeOptional(values.localRootPath),
      remark: normalizeOptional(values.remark),
    };
  }

  if (provider === 'oss') {
    return {
      ...baseStorageFields(values, isDefault),
      provider,
      objectAcl: values.objectAcl ?? 'default',
      ossRegion: normalizeOptional(values.ossRegion),
      ossEndpoint: normalizeOptional(values.ossEndpoint),
      ossBucket: normalizeOptional(values.ossBucket),
      ossAccessKeyId: normalizeOptional(values.ossAccessKeyId),
      ossAccessKeySecret: normalizeOptional(values.ossAccessKeySecret),
      remark: normalizeOptional(values.remark),
    };
  }

  if (provider === 's3') {
    return {
      ...baseStorageFields(values, isDefault),
      provider,
      objectAcl: values.objectAcl ?? 'default',
      s3Region: normalizeOptional(values.s3Region),
      s3Endpoint: normalizeOptional(values.s3Endpoint),
      s3Bucket: normalizeOptional(values.s3Bucket),
      s3AccessKeyId: normalizeOptional(values.s3AccessKeyId),
      s3SecretAccessKey: normalizeOptional(values.s3SecretAccessKey),
      s3AccountId: normalizeOptional(values.s3AccountId),
      s3ForcePathStyle: values.s3ForcePathStyle ?? false,
      remark: normalizeOptional(values.remark),
    };
  }

  // cos
  if (provider === 'cos') {
    return {
      ...baseStorageFields(values, isDefault),
      provider,
      objectAcl: values.objectAcl ?? 'default',
      cosRegion: normalizeOptional(values.cosRegion),
      cosBucket: normalizeOptional(values.cosBucket),
      cosSecretId: normalizeOptional(values.cosSecretId),
      cosSecretKey: normalizeOptional(values.cosSecretKey),
      remark: normalizeOptional(values.remark),
    };
  }

  if (provider === 'obs') {
    return {
      ...baseStorageFields(values, isDefault),
      provider,
      objectAcl: values.objectAcl ?? 'default',
      obsEndpoint: normalizeOptional(values.obsEndpoint),
      obsBucket: normalizeOptional(values.obsBucket),
      obsAccessKeyId: normalizeOptional(values.obsAccessKeyId),
      obsSecretAccessKey: normalizeOptional(values.obsSecretAccessKey),
      remark: normalizeOptional(values.remark),
    };
  }

  if (provider === 'kodo') {
    return {
      ...baseStorageFields(values, isDefault),
      provider,
      objectAcl: 'default',
      kodoAccessKey: normalizeOptional(values.kodoAccessKey),
      kodoSecretKey: normalizeOptional(values.kodoSecretKey),
      kodoBucket: normalizeOptional(values.kodoBucket),
      kodoRegion: normalizeOptional(values.kodoRegion),
      kodoEndpoint: normalizeOptional(values.kodoEndpoint),
      remark: normalizeOptional(values.remark),
    };
  }

  if (provider === 'bos') {
    return {
      ...baseStorageFields(values, isDefault),
      provider,
      objectAcl: values.objectAcl ?? 'default',
      bosEndpoint: normalizeOptional(values.bosEndpoint),
      bosBucket: normalizeOptional(values.bosBucket),
      bosAccessKeyId: normalizeOptional(values.bosAccessKeyId),
      bosSecretAccessKey: normalizeOptional(values.bosSecretAccessKey),
      remark: normalizeOptional(values.remark),
    };
  }

  if (provider === 'azure') {
    return {
      ...baseStorageFields(values, isDefault),
      provider,
      objectAcl: 'default',
      azureAccountName: normalizeOptional(values.azureAccountName),
      azureAccountKey: normalizeOptional(values.azureAccountKey),
      azureContainerName: normalizeOptional(values.azureContainerName),
      azureEndpoint: normalizeOptional(values.azureEndpoint),
      azureTenantId: normalizeOptional(values.azureTenantId),
      azureClientId: normalizeOptional(values.azureClientId),
      azureClientSecret: normalizeOptional(values.azureClientSecret),
      azureSubscriptionId: normalizeOptional(values.azureSubscriptionId),
      azureResourceGroup: normalizeOptional(values.azureResourceGroup),
      azureCloud: values.azureCloud ?? 'public',
      remark: normalizeOptional(values.remark),
    };
  }

  // sftp
  return {
    ...baseStorageFields(values, isDefault),
    provider,
    objectAcl: 'default',
    sftpHost: normalizeOptional(values.sftpHost),
    sftpPort: values.sftpPort,
    sftpUsername: normalizeOptional(values.sftpUsername),
    sftpPassword: normalizeOptional(values.sftpPassword),
    sftpPrivateKey: values.sftpPrivateKey,
    sftpRootPath: normalizeOptional(values.sftpRootPath),
    sftpBaseUrl: normalizeOptional(values.sftpBaseUrl),
    remark: normalizeOptional(values.remark),
  };
}

export function getStorageSummary(config: FileStorageConfig) {
  if (config.provider === 'local') return config.localRootPath || EMPTY_PLACEHOLDER;
  if (config.provider === 'oss')
    return [config.ossBucket, config.ossRegion].filter(Boolean).join(' / ') || EMPTY_PLACEHOLDER;
  if (config.provider === 's3')
    return [config.s3Bucket, config.s3Region].filter(Boolean).join(' / ') || EMPTY_PLACEHOLDER;
  if (config.provider === 'cos')
    return [config.cosBucket, config.cosRegion].filter(Boolean).join(' / ') || EMPTY_PLACEHOLDER;
  if (config.provider === 'obs')
    return [config.obsBucket, config.obsEndpoint].filter(Boolean).join(' / ') || EMPTY_PLACEHOLDER;
  if (config.provider === 'kodo')
    return [config.kodoBucket, config.kodoRegion].filter(Boolean).join(' / ') || EMPTY_PLACEHOLDER;
  if (config.provider === 'bos')
    return [config.bosBucket, config.bosEndpoint].filter(Boolean).join(' / ') || EMPTY_PLACEHOLDER;
  if (config.provider === 'azure')
    return [config.azureContainerName, config.azureAccountName].filter(Boolean).join(' / ') || EMPTY_PLACEHOLDER;
  if (config.provider === 'sftp')
    return [config.sftpHost, config.sftpRootPath].filter(Boolean).join(':') || EMPTY_PLACEHOLDER;
  return EMPTY_PLACEHOLDER;
}
