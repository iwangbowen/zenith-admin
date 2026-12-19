import type { FileVisibility } from '@zenith/shared/platform';

export interface ManagedFileUploadSource {
  sourceModule?: string | null;
  sourceRef?: string | null;
}

export interface ManagedFileUploadOptions extends ManagedFileUploadSource {
  visibility?: FileVisibility;
  contentHash?: string | null;
  /**
   * 跳过 `file_upload_allowed_types` 白名单校验（仍校验大小上限）。
   * 仅供自带内容策略的归属模块（企业网盘：扩展名黑名单 + 可执行文件魔数拦截）使用。
   */
  skipTypeCheck?: boolean;
  /** Only trusted owning services may select a tenant after authorizing the business object. */
  tenantId?: number | null;
}
