import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The workspace package exports point at TypeScript sources for tsx/Vite. Compiled
// verification resolves the same export map against each package's dist output
// instead of mutating package.json for the duration of a local run.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function loadPackage(name, directory) {
  const packageDir = path.join(repoRoot, 'packages', directory);
  const manifest = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
  const toDist = (target) => target.replace(/^\.\/src\//, './dist/').replace(/\.ts$/, '.js');
  return {
    name,
    packageDir,
    main: toDist(manifest.main),
    exports: Object.fromEntries(Object.entries(manifest.exports ?? {}).map(([key, target]) => [key, toDist(target)])),
  };
}

const packages = [
  loadPackage('@zenith/shared', 'shared'),
  loadPackage('@zenith/analytics-sdk', 'analytics-sdk'),
];

function matchExport(manifest, subpath) {
  for (const [key, target] of Object.entries(manifest.exports)) {
    if (!key.includes('*')) continue;
    const star = key.indexOf('*');
    const prefix = key.slice(0, star).replace(/^\.\//, '');
    const suffix = key.slice(star + 1);
    if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix)) continue;
    return target.replace('*', subpath.slice(prefix.length, subpath.length - suffix.length));
  }
  return null;
}

function resolveWorkspaceTarget(manifest, specifier) {
  if (specifier === manifest.name) return manifest.main;
  if (!specifier.startsWith(`${manifest.name}/`)) return null;
  const subpath = specifier.slice(manifest.name.length + 1);
  return manifest.exports[`./${subpath}`] ?? matchExport(manifest, subpath);
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    for (const manifest of packages) {
      const target = resolveWorkspaceTarget(manifest, specifier);
      if (target) {
        return { url: pathToFileURL(path.join(manifest.packageDir, target)).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
});
