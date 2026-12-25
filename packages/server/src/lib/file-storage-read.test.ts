import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readStoredFile } from './file-storage';
import { httpGet } from './http-client';
import type { FileStorageConfigRow } from '../db/schema';

vi.mock('./http-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./http-client')>()),
  httpGet: vi.fn(),
}));

it('rejects a missing local object before returning a successful download stream', async () => {
  const root = await mkdtemp(join(tmpdir(), 'storage-read-proof-'));
  try {
    const config = { provider: 'local', localRootPath: root } as FileStorageConfigRow;
    const file = {
      objectKey: 'missing.csv',
      originalName: 'report.csv',
      provider: 'local',
      bucketName: null,
      mimeType: 'text/csv',
    } as Parameters<typeof readStoredFile>[0];
    await expect(readStoredFile(file, config)).rejects.toMatchObject({ status: 410 });
    await writeFile(join(root, 'missing.csv'), 'abcdef');
    const result = await readStoredFile(file, config, { start: 1, end: 3 });
    expect(await new Response(result.stream).text()).toBe('bcd');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

describe('cloud object streaming download timeout', () => {
  beforeEach(() => {
    vi.mocked(httpGet).mockReset();
  });

  it.each([
    [
      'kodo',
      {
        kodoAccessKey: 'test-ak',
        kodoSecretKey: 'test-sk',
        kodoBucket: 'test-bucket',
        kodoEndpoint: 'https://cdn.example.com',
      },
    ],
    [
      'bos',
      {
        bosEndpoint: 'https://bj.bcebos.com',
        bosBucket: 'test-bucket',
        bosAccessKeyId: 'test-ak',
        bosSecretAccessKey: 'test-sk',
      },
    ],
  ] as const)('%s passes an explicit bounded timeout to httpGet', async (provider, extra) => {
    vi.mocked(httpGet).mockResolvedValue({
      ok: true,
      raw: {
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data'));
            controller.close();
          },
        }),
      },
    } as never);
    const config = { provider, ...extra } as unknown as FileStorageConfigRow;
    const file = {
      objectKey: 'uploads/a.bin',
      originalName: 'a.bin',
      provider,
      bucketName: null,
      mimeType: 'application/octet-stream',
    } as Parameters<typeof readStoredFile>[0];

    const result = await readStoredFile(file, config);

    await expect(new Response(result.stream).text()).resolves.toBe('data');
    expect(vi.mocked(httpGet)).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ timeout: 300_000 }));
  });
});
