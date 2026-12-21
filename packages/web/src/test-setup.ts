// Node 测试环境不创建 DOM，只提供 MSW 解析相对 handler 路径所需的 location，
// 以及 Web Storage 的最小内存实现（localStorage / sessionStorage）。
export {};

const origin = 'http://localhost:3000';
Object.defineProperty(globalThis, 'location', {
  value: {
    href: `${origin}/`,
    origin,
    protocol: 'http:',
    host: 'localhost:3000',
    hostname: 'localhost',
    port: '3000',
    pathname: '/',
    search: '',
    hash: '',
  },
  configurable: true,
});

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.get(String(key)) ?? null;
    },
    key(index: number) {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string) {
      data.delete(String(key));
    },
    setItem(key: string, value: string) {
      data.set(String(key), String(value));
    },
  };
  return storage;
}

for (const name of ['localStorage', 'sessionStorage'] as const) {
  Object.defineProperty(globalThis, name, {
    value: createMemoryStorage(),
    configurable: true,
  });
}

if (typeof globalThis.ProgressEvent === 'undefined') {
  class ProgressEventShim extends Event {
    readonly lengthComputable: boolean;
    readonly loaded: number;
    readonly total: number;

    constructor(type: string, init: ProgressEventInit = {}) {
      super(type);
      this.lengthComputable = init.lengthComputable ?? false;
      this.loaded = init.loaded ?? 0;
      this.total = init.total ?? 0;
    }
  }
  Object.defineProperty(globalThis, 'ProgressEvent', { value: ProgressEventShim, configurable: true });
}
