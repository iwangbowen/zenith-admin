import * as z from 'zod';
import {
  FILE_UPLOAD_DUPLICATE_POLICIES,
  UPLOAD_CHUNK_MAX_BYTES,
  UPLOAD_CHUNK_MIN_BYTES,
} from '../../platform/constants';
import { defineSettingsModule } from '../module-def';

const MIB = 1024 * 1024;

/** 通用文件上传的默认 MIME 白名单（`*` / `*\/*` 表示放行全部） */
export const DEFAULT_UPLOAD_ALLOWED_TYPES = [
  'image/*',
  'video/*',
  'audio/*',
  'application/pdf',
  'text/plain',
  'text/csv',
  'text/vtt',
  'application/zip',
  'application/x-zip-compressed',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-excel',
  'application/msword',
  'application/vnd.ms-powerpoint',
] as const;

/** 通用文件上传（托管文件 / 分片上传）限制 */
export const filesSettingsSchema = z
  .object({
    uploadDuplicatePolicy: z.enum(FILE_UPLOAD_DUPLICATE_POLICIES).default('keep').meta({
      title: '重复文件处理',
      description: '文件列表跳过同名同内容的文件，通用附件入口可复用匹配文件完成关联。文件列表可按批覆盖此设置。',
    }),
    uploadValidateType: z
      .boolean()
      .default(true)
      .meta({ title: '校验真实文件类型', description: '基于 magic bytes 识别，防止伪造 MIME type 绕过校验' }),
    uploadAllowedTypes: z
      .array(z.string().trim().min(1).max(128))
      .max(200)
      .default(() => [...DEFAULT_UPLOAD_ALLOWED_TYPES])
      .meta({ title: '允许的 MIME 类型', description: '支持通配符（如 image/*）；填 * 或 */* 放行全部类型' }),
    uploadMaxSizeMb: z
      .int()
      .min(0)
      .max(102_400)
      .default(0)
      .meta({ title: '单文件大小上限（MB）', description: '0 表示不限制；超过的上传（含分片）将被拒绝' }),
    chunkThresholdMb: z
      .int()
      .min(1)
      .max(UPLOAD_CHUNK_MAX_BYTES / MIB)
      .default(UPLOAD_CHUNK_MIN_BYTES / MIB)
      .meta({
        title: '分片上传阈值（MB）',
        description:
          '超过该大小的文件走分片上传 + 断点续传，不超过则单请求上传（含网盘简单上传 / 新版本）；受反向代理请求体上限约束',
      }),
    chunkSizeMb: z
      .int()
      .min(UPLOAD_CHUNK_MIN_BYTES / MIB)
      .max(UPLOAD_CHUNK_MAX_BYTES / MIB)
      .default(UPLOAD_CHUNK_MIN_BYTES / MIB)
      .meta({
        title: '分片大小（MB）',
        description: '服务端裁定的分片基线，不低于对象存储要求的最小分片；文件过大时自动上调以不超过片数上限',
      }),
    directUploadMaxActiveSessions: z
      .int()
      .min(0)
      .max(200)
      .default(20)
      .meta({ title: '浏览器直传最大在途会话', description: '每用户同时进行中的浏览器直传会话上限；0 表示不限制' }),
    directUploadHashVerifyMaxMb: z.int().min(0).max(102_400).default(256).meta({
      title: '直传服务端复核上限（MB）',
      description: '浏览器直传文件不超过该大小时服务端回读并复核 SHA-256；超过则只校验大小/类型，0 表示全部复核',
    }),
  })
  .meta({ id: 'Settings.Files' });

export type FilesSettings = z.output<typeof filesSettingsSchema>;

export const filesSettingsModule = defineSettingsModule({
  schema: filesSettingsSchema,
  title: '文件上传',
  description: '托管文件上传的类型校验、大小上限与分片策略',
  scope: 'platform',
  readPermission: 'system:setting:view',
  writePermission: 'system:setting:update',
  visibility: {
    chunkThresholdMb: 'authenticated',
    chunkSizeMb: 'authenticated',
    uploadDuplicatePolicy: 'authenticated',
  },
  sort: 40,
});
