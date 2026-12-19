import { describe, expect, it } from 'vitest';
import { uuidV7 } from './random';

describe('uuidV7', () => {
  it('encodes the timestamp, version 7 and RFC 4122 variant', () => {
    const now = 1_750_000_000_000;
    const id = uuidV7(now);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const timestamp = Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
    expect(timestamp).toBe(now);
  });
});
