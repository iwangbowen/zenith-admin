import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Ip2Region = require('node-ip2region') as {
  create: () => {
    btreeSearchSync: (ip: string) => { city: number; region: string } | null;
  };
};

export interface IpRegion {
  isPrivate: boolean;
  country: string;
  province: string;
  city: string;
  isp: string;
}

let searcher: ReturnType<typeof Ip2Region.create> | null = null;

function getSearcher() {
  searcher ??= Ip2Region.create();
  return searcher;
}

const LOCALHOST_IPS = new Set(['127.0.0.1', '::1', 'localhost']);

function isPrivateIp(ip: string): boolean {
  return (
    LOCALHOST_IPS.has(ip) ||
    ip.startsWith('::ffff:127.') ||
    ip.startsWith('192.168.') ||
    ip.startsWith('10.') ||
    ip.startsWith('172.')
  );
}

const REGION_CACHE_MAX = 4096;
const REGION_CACHE_TTL_MS = 30 * 60_000;
const regionCache = new Map<string, { value: IpRegion | null; expiresAt: number }>();

export function lookupIpRegion(ip: string | null | undefined): IpRegion | null {
  if (!ip) return null;
  const cleaned = ip.split(',')[0].trim();
  if (isPrivateIp(cleaned)) {
    return {
      isPrivate: true,
      country: '',
      province: '',
      city: '',
      isp: '',
    };
  }
  const now = Date.now();
  const cached = regionCache.get(cleaned);
  if (cached && cached.expiresAt > now) {
    regionCache.delete(cleaned);
    regionCache.set(cleaned, cached);
    return cached.value;
  }
  if (cached) regionCache.delete(cleaned);

  let value: IpRegion | null = null;
  try {
    const result = getSearcher().btreeSearchSync(cleaned);
    if (result?.region) {
      const parts = result.region.split('|').map((part) => (part === '0' ? '' : part));
      value = {
        isPrivate: false,
        country: parts[0] ?? '',
        province: parts[2] ?? '',
        city: parts[3] ?? '',
        isp: parts[4] ?? '',
      };
    }
  } catch {
    value = null;
  }
  if (regionCache.size >= REGION_CACHE_MAX) {
    const oldest = regionCache.keys().next().value;
    if (oldest !== undefined) regionCache.delete(oldest);
  }
  regionCache.set(cleaned, { value, expiresAt: now + REGION_CACHE_TTL_MS });
  return value;
}
