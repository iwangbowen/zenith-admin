/** 系统级监控：磁盘/内存/进程/温度（原 monitor.service.ts）。 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import logger from '../../../lib/logger';
import { listProcesses } from '../../ops/processes.service';
import { cache, fresh } from './monitor-cache';
import type { DiskInfo, TopProcessItem, TopProcesses, TemperatureSensor, TemperatureInfo, LinuxMemInfo } from './types';

const execFileAsync = promisify(execFile);

// ─── 磁盘信息（多挂载点，异步、非阻塞） ──────────────────────────────
const DISK_FS_BLACKLIST = new Set([
  'tmpfs',
  'devtmpfs',
  'devpts',
  'sysfs',
  'proc',
  'cgroup',
  'cgroup2',
  'pstore',
  'bpf',
  'mqueue',
  'debugfs',
  'tracefs',
  'configfs',
  'fusectl',
  'hugetlbfs',
  'rpc_pipefs',
  'autofs',
  'binfmt_misc',
  'overlay',
  'squashfs',
  'fuse.snapfuse',
  'fuse.lxcfs',
]);

function shouldSkipMount(mount: string, fsType: string): boolean {
  if (DISK_FS_BLACKLIST.has(fsType)) return true;
  if (
    mount.startsWith('/snap/') ||
    mount.startsWith('/var/lib/docker/') ||
    mount.startsWith('/run/') ||
    mount.startsWith('/sys/') ||
    mount.startsWith('/proc/') ||
    mount.startsWith('/dev/') ||
    mount.startsWith('/boot/efi')
  )
    return true;
  return false;
}

/**
 * Windows 磁盘信息。
 *
 * 优先 wmic：直接查 WMI，约 300ms；回退 PowerShell + CIM：wmic 在新版 Windows 已弃用/可能缺失。
 * 不用 `Get-PSDrive` 是因为启动 PowerShell 引擎常需 1-3 秒，采样并发时会撞上超时被杀，
 * 表现为「Command failed」但没有任何 stderr，磁盘指标长期为 0 且刷屏 warn。
 */
async function getWindowsDisks(): Promise<DiskInfo[]> {
  const toDisk = (name: string, total: number, free: number): DiskInfo | null => {
    if (!Number.isFinite(total) || total <= 0) return null;
    const used = total - free;
    return {
      filesystem: name,
      total,
      used,
      free,
      usagePercent: Math.round((used / total) * 100),
      mount: name,
    };
  };

  try {
    const { stdout } = await execFileAsync(
      'wmic',
      ['logicaldisk', 'where', 'DriveType=3', 'get', 'DeviceID,Size,FreeSpace', '/format:csv'],
      { timeout: 10_000, windowsHide: true },
    );
    const disks: DiskInfo[] = [];
    // CSV 首行是表头 Node,DeviceID,FreeSpace,Size
    for (const line of stdout.split(/\r?\n/).slice(1)) {
      const parts = line.trim().split(',');
      if (parts.length < 4) continue;
      const disk = toDisk(parts[1], Number(parts[3]), Number(parts[2]));
      if (disk) disks.push(disk);
    }
    if (disks.length > 0) return disks;
  } catch {
    /* wmic 已弃用或不可用，回退 PowerShell */
  }

  const { stdout } = await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object DeviceID,Size,FreeSpace | ConvertTo-Json -Compress',
    ],
    { timeout: 15_000, windowsHide: true },
  );
  const parsed: unknown = JSON.parse(stdout.trim() || '[]');
  const rows = Array.isArray(parsed) ? parsed : [parsed];
  const disks: DiskInfo[] = [];
  for (const rowRaw of rows) {
    const row = rowRaw as { DeviceID?: string; Size?: number | string; FreeSpace?: number | string };
    const disk = toDisk(row.DeviceID ?? '', Number(row.Size ?? 0), Number(row.FreeSpace ?? 0));
    if (disk) disks.push(disk);
  }
  return disks;
}

export async function getDisks(): Promise<DiskInfo[] | null> {
  const cached = fresh(cache.disks);
  if (cached !== undefined) return cached;
  try {
    let disks: DiskInfo[];
    if (process.platform === 'win32') {
      disks = await getWindowsDisks();
    } else {
      disks = [];
      const { stdout } = await execFileAsync('df', ['-PB1', '-T'], { timeout: 5000 });
      const lines = stdout.trim().split('\n').slice(1);
      const seen = new Set<string>();
      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        if (parts.length < 7) continue;
        const filesystem = parts[0];
        const fsType = parts[1];
        const total = Number.parseInt(parts[2], 10);
        const used = Number.parseInt(parts[3], 10);
        const free = Number.parseInt(parts[4], 10);
        const mount = parts.slice(6).join(' ');
        if (!Number.isFinite(total) || total <= 0) continue;
        if (shouldSkipMount(mount, fsType)) continue;
        const key = `${filesystem}|${mount}`;
        if (seen.has(key)) continue;
        seen.add(key);
        disks.push({
          filesystem,
          total,
          used,
          free,
          usagePercent: Math.round((used / total) * 100),
          mount,
        });
      }
      disks.sort((a, b) => b.total - a.total);
    }
    cache.disks = { at: Date.now(), value: disks };
    return disks;
  } catch (err) {
    // 保留 killed / code / stderr：只打 message 时超时被杀与命令失败长得一模一样，无法定位
    const e = err as { message?: string; killed?: boolean; code?: unknown; stderr?: string };
    logger.warn('[monitor] getDisks failed', {
      err: e.message ?? String(err),
      killed: e.killed ?? false,
      code: e.code ?? null,
      stderr: e.stderr?.trim() || null,
    });
    cache.disks = { at: Date.now(), value: null };
    return null;
  }
}

// ─── Linux meminfo（其他平台返回 null） ────────────────────────
export async function getLinuxMemInfo(): Promise<LinuxMemInfo | null> {
  if (process.platform !== 'linux') return null;
  const cached = fresh(cache.meminfo);
  if (cached !== undefined) return cached;
  try {
    const text = await fs.readFile('/proc/meminfo', 'utf8');
    const map: Record<string, number> = {};
    for (const line of text.split('\n')) {
      const m = /^(\w+):\s+(\d+)\s*kB/.exec(line);
      if (m) map[m[1]] = Number(m[2]) * 1024;
    }
    const swapTotal = map.SwapTotal ?? 0;
    const swapFree = map.SwapFree ?? 0;
    const value: LinuxMemInfo = {
      memTotal: map.MemTotal ?? 0,
      memFree: map.MemFree ?? 0,
      memAvailable: map.MemAvailable ?? 0,
      buffers: map.Buffers ?? 0,
      cached: map.Cached ?? 0,
      shared: map.Shmem ?? 0,
      swapTotal,
      swapFree,
      swapCached: map.SwapCached ?? 0,
      swapUsagePercent: swapTotal > 0 ? Math.round(((swapTotal - swapFree) / swapTotal) * 100) : 0,
      dirty: map.Dirty ?? 0,
      writeback: map.Writeback ?? 0,
    };
    cache.meminfo = { at: Date.now(), value };
    return value;
  } catch (err) {
    logger.warn('[monitor] getLinuxMemInfo failed', { err: String(err) });
    cache.meminfo = { at: Date.now(), value: null };
    return null;
  }
}

// ─── Top 进程（按 CPU / 内存）─────────────────────────────────────────
export async function getTopProcesses(limit = 5): Promise<TopProcesses | null> {
  const cached = fresh(cache.topProcs);
  if (cached !== undefined) return cached;
  try {
    const { processes } = await listProcesses();
    const map = (p: (typeof processes)[number]): TopProcessItem => ({
      pid: p.pid,
      name: p.name,
      cpu: Math.round((p.cpu ?? 0) * 10) / 10,
      memPercent: Math.round((p.memoryPercent ?? 0) * 10) / 10,
      memBytes: Math.round(p.memory ?? 0),
    });
    const byCpu = [...processes]
      .sort((a, b) => (b.cpu ?? 0) - (a.cpu ?? 0))
      .slice(0, limit)
      .map(map);
    const byMemory = [...processes]
      .sort((a, b) => (b.memory ?? 0) - (a.memory ?? 0))
      .slice(0, limit)
      .map(map);
    const result: TopProcesses = { byCpu, byMemory };
    cache.topProcs = { at: Date.now(), value: result };
    return result;
  } catch (err) {
    logger.warn('[monitor] getTopProcesses failed', { err: String(err) });
    cache.topProcs = { at: Date.now(), value: null };
    return null;
  }
}

// ─── CPU 温度（Linux /sys/class/thermal；其他平台返回 null）────────────
export async function getCpuTemperature(): Promise<TemperatureInfo | null> {
  const cached = fresh(cache.temperature);
  if (cached !== undefined) return cached;
  if (process.platform !== 'linux') {
    cache.temperature = { at: Date.now(), value: null };
    return null;
  }
  try {
    const base = '/sys/class/thermal';
    const zones = await fs.readdir(base).catch(() => [] as string[]);
    const sensors: TemperatureSensor[] = [];
    for (const zone of zones) {
      if (!zone.startsWith('thermal_zone')) continue;
      const [tempRaw, typeRaw] = await Promise.all([
        fs.readFile(`${base}/${zone}/temp`, 'utf8').catch(() => ''),
        fs.readFile(`${base}/${zone}/type`, 'utf8').catch(() => zone),
      ]);
      const milli = Number.parseInt(tempRaw.trim(), 10);
      if (!Number.isFinite(milli)) continue;
      sensors.push({ label: typeRaw.trim() || zone, celsius: Math.round((milli / 1000) * 10) / 10 });
    }
    // CPU 温度：优先匹配 x86_pkg_temp / coretemp / cpu，否则取最高传感器
    const cpuSensor = sensors.find((s) => /pkg|core|cpu|k10temp|soc/i.test(s.label));
    const cpu = cpuSensor?.celsius ?? (sensors.length > 0 ? Math.max(...sensors.map((s) => s.celsius)) : null);
    const result: TemperatureInfo = { cpu, sensors };
    cache.temperature = { at: Date.now(), value: result };
    return result;
  } catch (err) {
    logger.warn('[monitor] getCpuTemperature failed', { err: String(err) });
    cache.temperature = { at: Date.now(), value: null };
    return null;
  }
}
