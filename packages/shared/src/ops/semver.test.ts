import { describe, expect, it } from 'vitest';
import { compareSemver } from './semver';

describe('compareSemver', () => {
  it('orders release numbers and prerelease identifiers numerically', () => {
    const versions = ['1.10.0', '1.9.0', '1.10.0-rc.10', '1.10.0-rc.2'];

    expect(versions.sort(compareSemver)).toEqual([
      '1.9.0',
      '1.10.0-rc.2',
      '1.10.0-rc.10',
      '1.10.0',
    ]);
  });

  it('ignores build metadata and gives numeric prerelease identifiers lower precedence', () => {
    expect(compareSemver('1.0.0+build.9', '1.0.0+build.10')).toBe(0);
    expect(compareSemver('1.0.0-2', '1.0.0-beta')).toBeLessThan(0);
  });
});
