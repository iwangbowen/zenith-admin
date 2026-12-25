import { describe, expect, it } from 'vitest';
import { listAllOperations } from './contracts';
import { accessPlatformOnly } from './core/contract';

const operations = listAllOperations();
const PLATFORM_ONLY = 'multi-tenant';

function operationsUnderBasePath(basePath: string) {
  return operations.filter(
    ({ contract }) => contract.basePath === basePath || contract.basePath.startsWith(`${basePath}/`),
  );
}

function expectPlatformOnly(basePath: string) {
  const matched = operationsUnderBasePath(basePath);
  expect(matched.length, `${basePath} should have operations`).toBeGreaterThan(0);
  const ungated = matched
    .filter(({ op }) => accessPlatformOnly(op.access) !== PLATFORM_ONLY)
    .map(({ op }) => `${op.method.toUpperCase()} ${op.fullPath}`);
  expect(ungated, `${basePath} has tenant-callable platform operations`).toEqual([]);
}

describe('平台级全局表的接口写门禁', () => {
  it('AI 服务商配置与 HTTP 工具管理接口仅允许平台超管访问', () => {
    expectPlatformOnly('/api/ai/providers');
    const tools = operationsUnderBasePath('/api/ai/http-tools');
    expect(tools.length).toBeGreaterThan(0);
    const available = tools.find(({ op }) => op.fullPath === '/api/ai/http-tools/available');
    expect(available?.op.access).toBe('authenticated');
    const management = tools
      .filter(({ op }) => op.fullPath !== '/api/ai/http-tools/available')
      .map(({ op }) => `${op.method.toUpperCase()} ${op.fullPath}`);
    expect(management.length).toBeGreaterThan(0);
    const ungated = tools
      .filter(({ op }) => op.fullPath !== '/api/ai/http-tools/available')
      .filter(({ op }) => accessPlatformOnly(op.access) !== PLATFORM_ONLY)
      .map(({ op }) => `${op.method.toUpperCase()} ${op.fullPath}`);
    expect(ungated).toEqual([]);
  });

  it('全局配置写接口具备平台专属门禁，读取型字典接口保持可用', () => {
    for (const basePath of ['/api/tags', '/api/rate-plans', '/api/api-scopes']) {
      const writes = operationsUnderBasePath(basePath).filter(({ op }) => op.method !== 'get');
      expect(writes.length, `${basePath} should have writes`).toBeGreaterThan(0);
      expect(
        writes
          .filter(({ op }) => accessPlatformOnly(op.access) !== PLATFORM_ONLY)
          .map(({ op }) => `${op.method.toUpperCase()} ${op.fullPath}`),
      ).toEqual([]);
    }
    expectPlatformOnly('/api/retention-policies');
    expectPlatformOnly('/api/rate-limit');
    const maskWrites = operationsUnderBasePath('/api/data-mask').filter(
      ({ op }) => op.method === 'post' || op.method === 'put',
    );
    const policyWrites = maskWrites.filter(({ op }) => !op.fullPath.endsWith('/reveal'));
    expect(policyWrites.length).toBeGreaterThan(0);
    expect(policyWrites.every(({ op }) => accessPlatformOnly(op.access) === PLATFORM_ONLY)).toBe(true);
  });

  it('平台运维、基础设施与开放平台配置接口全部平台限定', () => {
    for (const basePath of [
      '/api/cron-jobs',
      '/api/file-storage-configs',
      '/api/system-scheduler',
      '/api/monitor',
      '/api/observability',
      '/api/job-monitor',
      '/api/open-api-stats',
      '/api/email-config',
      '/api/push-configs',
      '/api/app-releases',
      '/api/console-logs',
      '/api/api-access-logs',
      '/api/exception-logs',
      '/api/sql-monitor',
      '/api/cache',
      '/api/ip-access',
      '/api/ip-access-logs',
      '/api/db-admin',
      '/api/deploy',
      '/api/docker',
      '/api/firewall',
      '/api/host-files',
      '/api/log-files',
      '/api/log-viewer',
      '/api/network-diag',
      '/api/nginx-sites',
      '/api/ops-hosts',
      '/api/ops-overview',
      '/api/ports',
      '/api/processes',
      '/api/ssh-profiles',
      '/api/ssh-sftp',
      '/api/ssl-certificates',
      '/api/systemd',
      '/api/terminal-files',
      '/api/terminal-recordings',
      '/api/terminal-sessions',
    ]) {
      expectPlatformOnly(basePath);
    }
    const maintenance = operationsUnderBasePath('/api/maintenance');
    const maintenanceAdmin = maintenance.filter(
      ({ op }) => op.fullPath !== '/api/maintenance/status' && op.fullPath !== '/api/maintenance/access',
    );
    expect(maintenanceAdmin.length).toBeGreaterThan(0);
    expect(maintenanceAdmin.every(({ op }) => accessPlatformOnly(op.access) === PLATFORM_ONLY)).toBe(true);
    const signingKeys = operations.filter(
      ({ op }) => op.fullPath === '/api/oauth2/signing-keys' || op.fullPath === '/api/oauth2/signing-keys/rotate',
    );
    expect(signingKeys).toHaveLength(2);
    expect(signingKeys.every(({ op }) => accessPlatformOnly(op.access) === PLATFORM_ONLY)).toBe(true);
  });

  it('公开升级接口与通知偏好接口不施加平台门禁', () => {
    const publicRelease = operationsUnderBasePath('/api/public/app-releases');
    expect(publicRelease.length).toBeGreaterThan(0);
    expect(publicRelease.every(({ op }) => accessPlatformOnly(op.access) === false)).toBe(true);
    const preferences = operationsUnderBasePath('/api/notification-preferences');
    expect(preferences).toHaveLength(4);
    expect(preferences.every(({ op }) => op.access === 'authenticated')).toBe(true);
    expect(preferences.every(({ op }) => accessPlatformOnly(op.access) === false)).toBe(true);
  });
});
