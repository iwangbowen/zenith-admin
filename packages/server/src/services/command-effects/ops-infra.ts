import { HTTPException } from 'hono/http-exception';
import {
  createNetwork,
  createVolume,
  pruneContainers,
  pruneImages,
  pruneNetworks,
  pruneSystem,
  pruneVolumes,
  pullImage,
  removeImage,
  removeNetwork,
  removeVolume,
  restartContainer,
  startContainer,
  stopContainer,
} from '../ops/docker.service';
import { addFirewallRule, deleteFirewallRule, setFirewallEnabled } from '../ops/firewall.service';
import {
  createNginxSite,
  deleteNginxSite,
  disableNginxSite,
  enableNginxSite,
  reloadNginx,
  testNginxConfig,
  updateNginxSiteContent,
} from '../ops/nginx-sites.service';
import {
  hostFileChmod,
  hostFileCreate,
  hostFileDelete,
  hostFileRename,
  hostFileWriteText,
} from '../ops/host-files.service';
import { sftpChmod, sftpCreate, sftpDelete, sftpRename, sftpWriteText } from '../ops/ssh-sftp.service';
import {
  chmodEntry,
  copyEntry,
  createEntry,
  deleteEntry,
  moveEntry,
  renameEntry,
  writeTextFile,
} from '../ops/terminal-files.service';
import { deleteSslCertificate, generateSelfSignedCert, uploadCert } from '../ops/ssl-certificates.service';
import {
  listOpsHosts,
  probeAllOpsHosts,
  probeOpsHost,
  resetOpsHostKey,
  testOpsHostConnection,
} from '../ops/hosts.service';
import { killProcess, setProcessPriority } from '../ops/processes.service';
import { controlService } from '../ops/systemd.service';
import { batchDeleteLogFiles, deleteLogFile } from '../ops/log-files.service';
import { deleteDeployRelease, syncDeployTarget } from '../ops/deploy-engine.service';
import {
  configureOssUploadCors,
  configureStorageUploadCors,
  saveUploadCorsOrigins,
  updateDraftFileStorageConfigBucketAccess,
  updateFileStorageConfigBucketAccess,
} from '../files/file-storage-configs.service';
import { getUserPermissions, isSuperAdmin } from '../../lib/permissions';
import type { StoredCommandActor } from '../../lib/command-kernel/effects/actor';
import { inputBody, inputParams, inputQuery, registerPayloadEffect } from './payload';

function requireUserId(userId: number | undefined | null): number {
  if (typeof userId !== 'number' || !Number.isSafeInteger(userId) || userId <= 0) {
    throw new HTTPException(401, { message: '命令缺少操作者身份' });
  }
  return userId;
}

function optionalPositive(value: unknown): number | undefined {
  const num = Number(value);
  return Number.isSafeInteger(num) && num > 0 ? num : undefined;
}

async function assertRemoteHostAccess(actor: StoredCommandActor | null, hostId?: number | null): Promise<void> {
  if (hostId == null) return;
  const user = actor?.user;
  if (!user) throw new HTTPException(403, { message: '缺少远程主机访问权限' });
  if (user.tenantId != null) throw new HTTPException(403, { message: '远程运维仅限平台管理员' });
  if (isSuperAdmin(user)) return;
  const permissions = await getUserPermissions(user.userId);
  if (!permissions.includes('system:host:use')) {
    throw new HTTPException(403, { message: '缺少远程主机访问权限（system:host:use）' });
  }
}

export function registerOpsInfraCommandEffects(): void {
  registerPayloadEffect('docker.id.start.post', async ({ input }) => {
    await startContainer(String(inputParams(input).id));
    return null;
  });
  registerPayloadEffect('docker.id.stop.post', async ({ input }) => {
    await stopContainer(String(inputParams(input).id));
    return null;
  });
  registerPayloadEffect('docker.id.restart.post', async ({ input }) => {
    await restartContainer(String(inputParams(input).id));
    return null;
  });
  registerPayloadEffect('docker.images.id.delete', async ({ input }) => {
    await removeImage(String(inputParams(input).id));
    return null;
  });
  registerPayloadEffect('docker.images.pull.post', async ({ input }) => {
    await pullImage(String(inputBody(input).repoTag ?? ''));
    return null;
  });
  registerPayloadEffect('docker.networks.id.delete', async ({ input }) => {
    await removeNetwork(String(inputParams(input).id));
    return null;
  });
  registerPayloadEffect('docker.networks.post', async ({ input }) => {
    const { name, driver, internal } = inputBody(input) as {
      name: string;
      driver?: string;
      internal?: boolean;
    };
    await createNetwork(name, String(driver ?? 'bridge'), Boolean(internal));
    return null;
  });
  registerPayloadEffect('docker.volumes.name.delete', async ({ input }) => {
    await removeVolume(String(inputParams(input).name));
    return null;
  });
  registerPayloadEffect('docker.volumes.post', async ({ input }) => {
    const { name, driver } = inputBody(input) as { name: string; driver?: string };
    await createVolume(name, String(driver ?? 'local'));
    return null;
  });
  registerPayloadEffect('docker.prune.containers.post', async () => pruneContainers());
  registerPayloadEffect('docker.prune.images.post', async ({ input }) => pruneImages(Boolean(inputQuery(input).all)));
  registerPayloadEffect('docker.prune.networks.post', async () => pruneNetworks());
  registerPayloadEffect('docker.prune.volumes.post', async () => pruneVolumes());
  registerPayloadEffect('docker.prune.system.post', async () => pruneSystem());

  registerPayloadEffect('firewall.rules.post', async ({ input }) => {
    if (inputQuery(input).hostId != null) throw new HTTPException(400, { message: '远程防火墙只支持只读查看' });
    await addFirewallRule(inputBody(input) as unknown as Parameters<typeof addFirewallRule>[0]);
    return null;
  });
  registerPayloadEffect('firewall.rules.id.delete', async ({ input }) => {
    if (inputQuery(input).hostId != null) throw new HTTPException(400, { message: '远程防火墙只支持只读查看' });
    await deleteFirewallRule(String(inputParams(input).id));
    return null;
  });
  registerPayloadEffect('firewall.enable.post', async ({ input }) => {
    if (inputQuery(input).hostId != null) throw new HTTPException(400, { message: '远程防火墙只支持只读查看' });
    await setFirewallEnabled(true);
    return null;
  });
  registerPayloadEffect('firewall.disable.post', async ({ input }) => {
    if (inputQuery(input).hostId != null) throw new HTTPException(400, { message: '远程防火墙只支持只读查看' });
    await setFirewallEnabled(false);
    return null;
  });

  registerPayloadEffect('nginx.sites.test.post', async () => testNginxConfig());
  registerPayloadEffect('nginx.sites.reload.post', async () => {
    await reloadNginx();
    return null;
  });
  registerPayloadEffect('nginx.sites.post', async ({ input }) => {
    const body = inputBody(input) as unknown as Parameters<typeof createNginxSite>[0];
    await createNginxSite(body);
    return null;
  });
  registerPayloadEffect('nginx.sites.name.put', async ({ input }) => {
    const { name } = inputParams(input) as { name: string };
    await updateNginxSiteContent(name, String(inputBody(input).content ?? ''));
    return null;
  });
  registerPayloadEffect('nginx.sites.name.delete', async ({ input }) => {
    const { name } = inputParams(input) as { name: string };
    await deleteNginxSite(name);
    return null;
  });
  registerPayloadEffect('nginx.sites.name.enable.post', async ({ input }) => {
    const { name } = inputParams(input) as { name: string };
    await enableNginxSite(name);
    return null;
  });
  registerPayloadEffect('nginx.sites.name.disable.post', async ({ input }) => {
    const { name } = inputParams(input) as { name: string };
    await disableNginxSite(name);
    return null;
  });

  registerPayloadEffect('host.files.hostId.content.put', async ({ input, actor }) => {
    const hostId = Number(inputParams(input).hostId);
    await assertRemoteHostAccess(actor, hostId);
    const body = inputBody(input) as { path: string; content: string; baseEtag?: string };
    return hostFileWriteText(hostId, body.path, body.content, body.baseEtag);
  });
  registerPayloadEffect('host.files.hostId.create.post', async ({ input, actor }) => {
    const hostId = Number(inputParams(input).hostId);
    await assertRemoteHostAccess(actor, hostId);
    const body = inputBody(input) as { path: string; type: 'file' | 'dir' };
    return hostFileCreate(hostId, body.path, body.type);
  });
  registerPayloadEffect('host.files.hostId.rename.post', async ({ input, actor }) => {
    const hostId = Number(inputParams(input).hostId);
    await assertRemoteHostAccess(actor, hostId);
    const body = inputBody(input) as { from: string; to: string };
    return hostFileRename(hostId, body.from, body.to);
  });
  registerPayloadEffect('host.files.hostId.entry.delete', async ({ input, actor }) => {
    const hostId = Number(inputParams(input).hostId);
    await assertRemoteHostAccess(actor, hostId);
    await hostFileDelete(hostId, String(inputQuery(input).path ?? ''));
    return null;
  });
  registerPayloadEffect('host.files.hostId.chmod.post', async ({ input, actor }) => {
    const hostId = Number(inputParams(input).hostId);
    await assertRemoteHostAccess(actor, hostId);
    const body = inputBody(input) as { path: string; mode: string };
    await hostFileChmod(hostId, body.path, Number(body.mode));
    return null;
  });

  registerPayloadEffect('ssh.sftp.profileId.content.put', async ({ input, actor }) => {
    const profileId = Number(inputParams(input).profileId);
    const userId = requireUserId(actor?.user?.userId);
    const body = inputBody(input) as { path: string; content: string; baseEtag?: string };
    return sftpWriteText(userId, profileId, body.path, body.content, body.baseEtag);
  });
  registerPayloadEffect('ssh.sftp.profileId.create.post', async ({ input, actor }) => {
    const profileId = Number(inputParams(input).profileId);
    const userId = requireUserId(actor?.user?.userId);
    const body = inputBody(input) as { path: string; type: 'file' | 'dir' };
    return sftpCreate(userId, profileId, body.path, body.type);
  });
  registerPayloadEffect('ssh.sftp.profileId.rename.post', async ({ input, actor }) => {
    const profileId = Number(inputParams(input).profileId);
    const userId = requireUserId(actor?.user?.userId);
    const body = inputBody(input) as { from: string; to: string };
    return sftpRename(userId, profileId, body.from, body.to);
  });
  registerPayloadEffect('ssh.sftp.profileId.entry.delete', async ({ input, actor }) => {
    const profileId = Number(inputParams(input).profileId);
    const userId = requireUserId(actor?.user?.userId);
    await sftpDelete(userId, profileId, String(inputQuery(input).path ?? ''));
    return null;
  });
  registerPayloadEffect('ssh.sftp.profileId.chmod.post', async ({ input, actor }) => {
    const profileId = Number(inputParams(input).profileId);
    const userId = requireUserId(actor?.user?.userId);
    const body = inputBody(input) as { path: string; mode: string };
    await sftpChmod(userId, profileId, body.path, Number(body.mode));
    return null;
  });

  registerPayloadEffect('terminal.files.content.put', async ({ input }) => {
    const body = inputBody(input) as { path: string; content: string; baseEtag?: string };
    return writeTextFile(body.path, body.content, body.baseEtag);
  });
  registerPayloadEffect('terminal.files.create.post', async ({ input }) => {
    const body = inputBody(input) as { path: string; type: 'file' | 'dir' };
    return createEntry(body.path, body.type);
  });
  registerPayloadEffect('terminal.files.rename.post', async ({ input }) => {
    const body = inputBody(input) as { from: string; to: string };
    return renameEntry(body.from, body.to);
  });
  registerPayloadEffect('terminal.files.entry.delete', async ({ input }) => {
    await deleteEntry(String(inputQuery(input).path ?? ''));
    return null;
  });
  registerPayloadEffect('terminal.files.move.post', async ({ input }) => {
    const body = inputBody(input) as { from: string; to: string };
    return moveEntry(body.from, body.to);
  });
  registerPayloadEffect('terminal.files.copy.post', async ({ input }) => {
    const body = inputBody(input) as { from: string; to: string };
    return copyEntry(body.from, body.to);
  });
  registerPayloadEffect('terminal.files.chmod.post', async ({ input }) => {
    const body = inputBody(input) as { path: string; mode: string };
    await chmodEntry(body.path, Number(body.mode));
    return null;
  });

  registerPayloadEffect('ssl.certificates.generate.post', async ({ input }) =>
    generateSelfSignedCert(inputBody(input) as Parameters<typeof generateSelfSignedCert>[0]),
  );
  registerPayloadEffect('ssl.certificates.upload.post', async ({ input }) =>
    uploadCert(inputBody(input) as Parameters<typeof uploadCert>[0]),
  );
  registerPayloadEffect('ssl.certificates.id.delete', async ({ input }) => {
    await deleteSslCertificate(Number(inputParams(input).id));
    return null;
  });

  registerPayloadEffect('ops.hosts.id.test.post', async ({ input }) =>
    testOpsHostConnection(Number(inputParams(input).id)),
  );
  registerPayloadEffect('ops.hosts.id.probe.post', async ({ input }) => probeOpsHost(Number(inputParams(input).id)));
  registerPayloadEffect('ops.hosts.probe.all.post', async () => {
    await probeAllOpsHosts();
    return listOpsHosts();
  });
  registerPayloadEffect('ops.hosts.id.reset.host.key.post', async ({ input }) => {
    await resetOpsHostKey(Number(inputParams(input).id));
    return null;
  });

  registerPayloadEffect('ports.pid.delete', async ({ input, actor }) => {
    const pid = Number(inputParams(input).pid);
    const hostId = optionalPositive(inputQuery(input).hostId);
    await assertRemoteHostAccess(actor, hostId);
    await killProcess(pid, 'SIGTERM', hostId);
    return null;
  });
  registerPayloadEffect('processes.pid.delete', async ({ input, actor }) => {
    const pid = Number(inputParams(input).pid);
    const signal = String(inputBody(input).signal ?? 'SIGTERM');
    const hostId = optionalPositive(inputQuery(input).hostId);
    await assertRemoteHostAccess(actor, hostId);
    await killProcess(pid, signal, hostId);
    return null;
  });
  registerPayloadEffect('processes.pid.priority.put', async ({ input, actor }) => {
    const pid = Number(inputParams(input).pid);
    const hostId = optionalPositive(inputQuery(input).hostId);
    await assertRemoteHostAccess(actor, hostId);
    await setProcessPriority(pid, inputBody(input), hostId);
    return null;
  });

  registerPayloadEffect('systemd.name.action.post', async ({ input, actor }) => {
    const { name, action } = inputParams(input) as { name: string; action: string };
    if (!/^[a-zA-Z0-9_@.-]{1,128}$/.test(name)) throw new HTTPException(400, { message: '非法服务名' });
    const hostId = optionalPositive(inputQuery(input).hostId);
    await assertRemoteHostAccess(actor, hostId);
    await controlService(name, action as Parameters<typeof controlService>[1], hostId);
    return null;
  });

  registerPayloadEffect('log.files.filename.delete', async ({ input }) => {
    await deleteLogFile(String(inputParams(input).filename));
    return null;
  });
  registerPayloadEffect('log.files.batch.delete', async ({ input }) => {
    const filenames = (inputBody(input).filenames as string[] | undefined) ?? [];
    return { deleted: await batchDeleteLogFiles(filenames) };
  });

  registerPayloadEffect('deploy.releases.id.delete', async ({ input }) => {
    await deleteDeployRelease(Number(inputParams(input).id));
    return null;
  });
  registerPayloadEffect('deploy.targets.id.sync.post', async ({ input }) =>
    syncDeployTarget(Number(inputParams(input).id)),
  );

  registerPayloadEffect('file.storage.configs.oss.upload.cors.put', async ({ input }) =>
    configureOssUploadCors(inputBody(input) as Parameters<typeof configureOssUploadCors>[0]),
  );
  registerPayloadEffect('file.storage.configs.upload.cors.put', async ({ input }) =>
    configureStorageUploadCors(inputBody(input) as Parameters<typeof configureStorageUploadCors>[0]),
  );
  registerPayloadEffect('file.storage.configs.upload.cors.rules.put', async ({ input }) => {
    const result = await saveUploadCorsOrigins(inputBody(input) as Parameters<typeof saveUploadCorsOrigins>[0]);
    return { changed: result.changed };
  });
  registerPayloadEffect('file.storage.configs.test.bucket.access.put', async ({ input }) => {
    const body = inputBody(input) as unknown as {
      config: Parameters<typeof updateDraftFileStorageConfigBucketAccess>[0];
      changes: Parameters<typeof updateDraftFileStorageConfigBucketAccess>[1];
    };
    return updateDraftFileStorageConfigBucketAccess(body.config, body.changes);
  });
  registerPayloadEffect('file.storage.configs.id.bucket.access.put', async ({ input }) => {
    const { id } = inputParams(input) as { id: number };
    return updateFileStorageConfigBucketAccess(
      id,
      inputBody(input) as unknown as Parameters<typeof updateFileStorageConfigBucketAccess>[1],
    );
  });
}
