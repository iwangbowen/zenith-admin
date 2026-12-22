import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToPipeableStream } from 'react-dom/server';

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ id: 'test-router' }),
}));

vi.mock('@tanstack/react-router-devtools', () => ({
  TanStackRouterDevtools: ({ router, position }: { router: { id?: string }; position?: string }) => (
    <div data-devtools="injected">{`${router.id ?? 'unknown'}:${position ?? ''}`}</div>
  ),
}));

const originalLocation = globalThis.location;

afterEach(() => {
  Object.defineProperty(globalThis, 'location', {
    value: originalLocation,
    configurable: true,
  });
  vi.resetModules();
});

describe('RouterDevtoolsHost lazy injection', () => {
  it('injects TanStack Router Devtools when the development query parameter is present', async () => {
    Object.defineProperty(globalThis, 'location', {
      value: { ...originalLocation, search: '?tanstack-devtools' },
      configurable: true,
    });
    vi.resetModules();
    const { RouterDevtoolsHost } = await import('./RouterDevtools');

    const html = await new Promise<string>((resolve, reject) => {
      let output = '';
      const writable = new Writable({
        write(chunk, _encoding, callback) {
          output += String(chunk);
          callback();
        },
      });
      writable.on('finish', () => resolve(output));
      const { pipe } = renderToPipeableStream(<RouterDevtoolsHost />, {
        onAllReady() {
          pipe(writable);
        },
        onError(error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      });
    });

    expect(html).toContain('data-devtools="injected"');
    expect(html).toContain('test-router:bottom-right');
  });
});
