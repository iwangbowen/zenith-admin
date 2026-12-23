import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

/** Bundle the built-in icon data together without pulling in the consumers of each icon. */
export function builtinMenuIconPlugin() {
  return {
    name: 'zenith-builtin-menu-icons',
    apply: 'build',
    enforce: 'pre',
    async transform(code, id) {
      // Only the lazy registry uses this view. It has always omitted the *Icon aliases.
      if (/[\\/]lucide-react[\\/]dist[\\/]cjs[\\/]lucide-react\.js\?zenith-catalog$/.test(id)) {
        return { code: code.replace(/^exports\.[A-Z]\w*Icon = \w+;\r?\n/gm, ''), map: null };
      }
      if (!/[\\/]utils[\\/]builtin-menu-icons\.ts$/.test(id)) return;
      const exports = code.match(/export\s*\{([^}]+)\}\s*from\s*['"]lucide-react['"]/);
      if (!exports) throw new Error('Expected named Lucide exports in the built-in menu icon module');
      const names = exports[1]
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean);
      const entry = new URL('../esm/lucide-react.mjs', pathToFileURL(require.resolve('lucide-react')));
      const source = await readFile(entry, 'utf8');
      const modules = new Map();
      for (const [, named, path] of source.matchAll(/export \{([^}\n]+)\} from ['"]\.\/icons\/([^'"]+)['"]/g)) {
        for (const [, name] of named.matchAll(/\bdefault as (\w+)/g)) modules.set(name, path);
      }
      const declarations = await Promise.all(
        names.map(async (name) => {
          const module = modules.get(name);
          if (!module) throw new Error(`Missing Lucide icon export: ${name}`);
          const { __iconData: icon } = await import(new URL(`./icons/${module}`, entry).href);
          if (!Array.isArray(icon?.node)) throw new Error(`Missing Lucide icon data: ${name}`);
          return `export const ${name} = createLucideIcon(${JSON.stringify(icon)});`;
        }),
      );
      return { code: `import { createLucideIcon } from 'lucide-react';\n${declarations.join('\n')}`, map: null };
    },
  };
}
