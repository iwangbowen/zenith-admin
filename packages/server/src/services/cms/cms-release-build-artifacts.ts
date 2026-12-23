import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { CMS_STATIC_ROOT, isStrictlyWithin, pathToStaticFile } from './cms-static-path';
import { signCmsTelemetryPage, verifyCmsTelemetryPageToken } from './cms-telemetry-context';
import { memoCmsBuild } from './cms-build-context';
import { stampCmsDeliveryMarkers } from './cms-delivery-markers';

export interface CmsBuildArtifact {
  path: string;
  checksum: string;
  size: number;
}
export interface CmsBuildTarget {
  key: string;
  fingerprint: string;
  artifacts: CmsBuildArtifact[];
}
export interface CmsBuildContentDependencies {
  collections: string;
  details: ReadonlyMap<number, string>;
}

/** Content-addressed blob shared by generation directories through hard links. */
export async function cmsArtifactBlobFile(siteCode: string, checksum: string, root = CMS_STATIC_ROOT): Promise<string> {
  if (!/^[a-f0-9]{64}$/.test(checksum)) throw new Error('Invalid CMS artifact checksum');
  if (!/^[a-z0-9][a-z0-9_-]{0,49}$/i.test(siteCode)) throw new Error('Invalid CMS artifact scope');
  const blobRoot = path.resolve(root, siteCode, '_blobs', checksum.slice(0, 2));
  const filename = path.resolve(blobRoot, checksum);
  if (!isStrictlyWithin(path.resolve(root, siteCode, '_blobs'), filename) || !isStrictlyWithin(root, filename))
    throw new Error('Invalid CMS artifact blob path');
  let current = path.resolve(root);
  for (const segment of path.relative(root, filename).split(path.sep)) {
    current = path.join(current, segment);
    try {
      if ((await fs.lstat(current)).isSymbolicLink())
        throw new Error('CMS artifact blobs cannot contain symbolic links');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return filename;
}

async function ensureCmsArtifactBlob(
  siteCode: string,
  bytes: Buffer,
  checksum: string,
  root?: string,
): Promise<string> {
  const filename = await cmsArtifactBlobFile(siteCode, checksum, root);
  await ensureCmsBuildArtifactDirectory(filename);
  try {
    const existing = await fs.readFile(filename);
    if (existing.length === bytes.length && createHash('sha256').update(existing).digest('hex') === checksum)
      return filename;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, bytes);
    await fs.rename(temporary, filename);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return filename;
}

async function linkCmsArtifactBlob(blob: string, destination: string): Promise<void> {
  await ensureCmsBuildArtifactDirectory(destination);
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    try {
      await fs.link(blob, temporary);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!['EXDEV', 'EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(code ?? '')) throw error;
      await fs.copyFile(blob, temporary);
    }
    await fs.rename(temporary, destination);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/** Remove blob objects no longer referenced by any retained deployment manifest. */
export async function pruneCmsArtifactBlobs(
  siteCode: string,
  referenced: ReadonlySet<string>,
  root = CMS_STATIC_ROOT,
): Promise<number> {
  const blobRoot = path.resolve(root, siteCode, '_blobs');
  if (!isStrictlyWithin(root, blobRoot)) return 0;
  let removed = 0;
  const walk = async (directory: string): Promise<void> => {
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const target = path.resolve(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error('CMS artifact blobs cannot contain symbolic links');
      if (entry.isDirectory()) await walk(target);
      else if (entry.isFile() && !referenced.has(entry.name)) {
        await fs.rm(target, { force: true });
        removed += 1;
      }
    }
    const rest = await fs.readdir(directory).catch(() => ['keep']);
    if (rest.length === 0) await fs.rmdir(directory).catch(() => undefined);
  };
  await walk(blobRoot);
  return removed;
}

/** Compare checkpoints with the freshly re-read manifest; no second read of every file is needed. */
export function cmsBuildTargetMatchesManifest(
  target: CmsBuildTarget,
  manifest: ReadonlyMap<string, CmsBuildArtifact>,
): boolean {
  return target.artifacts.every((expected) => {
    const actual = manifest.get(expected.path);
    return actual?.checksum === expected.checksum && actual.size === expected.size;
  });
}

export function cmsBuildDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/** Reuse mkdir work only. Symlink and containment validation still runs on every artifact access. */
export function ensureCmsBuildArtifactDirectory(filename: string): Promise<void> {
  const directory = path.dirname(filename);
  return memoCmsBuild(`artifact-directory:${directory}`, async () => {
    await fs.mkdir(directory, { recursive: true });
  });
}

/** Changes outside an independent page invalidate all pages, including navigation and collections. */
export function cmsBuildTargetFingerprint(
  globalHash: string,
  key: string,
  pages: ReadonlyMap<number, string>,
  frozenAt?: string,
  contents?: CmsBuildContentDependencies,
): string {
  const [scope, phase, id] = key.split('|');
  const contentDependency = contents
    ? scope === '~site' && phase === '2'
      ? (contents.details.get(Number(id)) ?? null)
      : contents.collections
    : null;
  return cmsBuildDigest([
    globalHash,
    key,
    contentDependency,
    scope === '~site' && phase === '4' ? (pages.get(Number(id)) ?? null) : null,
    scope === '~meta' ? (frozenAt ?? null) : null,
  ]);
}

export function rebindCmsArtifactAttribution(
  html: string,
  releaseId: number,
  deploymentId: number,
  visibilityEpoch = 0,
): string {
  html = html.replace(
    /(<meta\b[^>]*\bname=["']cms-telemetry-context["'][^>]*\bcontent=["'])([^"']*)(["'][^>]*>)/gi,
    (tag, before: string, token: string, after: string) => {
      const page = verifyCmsTelemetryPageToken(token);
      return page ? `${before}${signCmsTelemetryPage({ ...page, releaseId, deploymentId }).contextToken}${after}` : tag;
    },
  );
  for (const [name, value] of [
    ['cms-release-id', releaseId],
    ['cms-deployment-id', deploymentId],
  ] as const) {
    html = html.replace(
      new RegExp(`(<meta\\b[^>]*\\bname=["']${name}["'][^>]*\\bcontent=["'])[^"']*(["'][^>]*>)`, 'gi'),
      (_tag, before: string, after: string) => `${before}${value}${after}`,
    );
  }
  return stampCmsDeliveryMarkers(html, { releaseId, generationId: deploymentId, visibilityEpoch });
}

/** Every read/write rejects symbolic links, including intermediate site/generation directories. */
export async function cmsBuildArtifactFile(
  siteCode: string,
  generationId: number,
  relative: string,
  root = CMS_STATIC_ROOT,
): Promise<string> {
  if (!/^[a-z0-9][a-z0-9_-]{0,49}$/i.test(siteCode) || !Number.isSafeInteger(generationId) || generationId <= 0)
    throw new Error('Invalid CMS artifact scope');
  const generationRoot = path.resolve(root, siteCode, `generation-${generationId}`);
  const filename = path.resolve(generationRoot, pathToStaticFile(relative));
  if (!isStrictlyWithin(generationRoot, filename) || !isStrictlyWithin(root, generationRoot))
    throw new Error('Invalid CMS artifact path');
  const paths: string[] = [];
  for (let current = filename; current !== path.resolve(root); current = path.dirname(current)) paths.push(current);
  await Promise.all(
    paths.map(async (current) => {
      try {
        if ((await fs.lstat(current)).isSymbolicLink())
          throw new Error('CMS artifact paths cannot contain symbolic links');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }),
  );
  return filename;
}

export async function inspectCmsBuildArtifacts(
  siteCode: string,
  generationId: number,
  paths: readonly string[],
  root = CMS_STATIC_ROOT,
): Promise<CmsBuildArtifact[]> {
  const artifacts: CmsBuildArtifact[] = [];
  for (const relative of [...new Set(paths)].sort((a, b) => a.localeCompare(b))) {
    const bytes = await fs.readFile(await cmsBuildArtifactFile(siteCode, generationId, relative, root));
    artifacts.push({ path: relative, checksum: createHash('sha256').update(bytes).digest('hex'), size: bytes.length });
  }
  return artifacts;
}

export async function validateCmsBuildTarget(
  siteCode: string,
  generationId: number,
  target: CmsBuildTarget,
  root = CMS_STATIC_ROOT,
): Promise<boolean> {
  try {
    const actual = await inspectCmsBuildArtifacts(
      siteCode,
      generationId,
      target.artifacts.map((artifact) => artifact.path),
      root,
    );
    const expected = [...target.artifacts].sort((a, b) => a.path.localeCompare(b.path));
    return (
      actual.length === expected.length &&
      actual.every(
        (artifact, index) =>
          artifact.path === expected[index].path &&
          artifact.size === expected[index].size &&
          artifact.checksum === expected[index].checksum,
      )
    );
  } catch {
    return false;
  }
}

/** Rebind verified HTML for the destination generation and link byte-identical assets. */
export async function reuseCmsBuildTarget(input: {
  siteCode: string;
  sourceGenerationId: number;
  generationId: number;
  releaseId: number;
  visibilityEpoch?: number;
  target: CmsBuildTarget;
  assertCurrent: () => Promise<void>;
  root?: string;
}): Promise<CmsBuildArtifact[] | null> {
  const output: CmsBuildArtifact[] = [];
  for (const artifact of input.target.artifacts) {
    let bytes: Buffer;
    const [source, destination] = await Promise.all([
      cmsBuildArtifactFile(input.siteCode, input.sourceGenerationId, artifact.path, input.root).catch(() => null),
      cmsBuildArtifactFile(input.siteCode, input.generationId, artifact.path, input.root),
    ]);
    if (source === null) return null;
    try {
      bytes = await fs.readFile(source);
    } catch {
      return null;
    }
    if (bytes.length !== artifact.size || createHash('sha256').update(bytes).digest('hex') !== artifact.checksum)
      return null;
    await ensureCmsBuildArtifactDirectory(destination);
    if (artifact.path.endsWith('.html')) {
      bytes = Buffer.from(
        rebindCmsArtifactAttribution(
          bytes.toString('utf8'),
          input.releaseId,
          input.generationId,
          input.visibilityEpoch,
        ),
      );
      const temporary = `${destination}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temporary, bytes);
        await input.assertCurrent();
        await fs.rename(temporary, destination);
      } catch (error) {
        await fs.rm(temporary, { force: true });
        throw error;
      }
      output.push({
        path: artifact.path,
        checksum: createHash('sha256').update(bytes).digest('hex'),
        size: bytes.length,
      });
    } else {
      await input.assertCurrent();
      const blob = await ensureCmsArtifactBlob(input.siteCode, bytes, artifact.checksum, input.root);
      await linkCmsArtifactBlob(blob, destination);
      output.push(artifact);
    }
  }
  return output.sort((a, b) => a.path.localeCompare(b.path));
}
