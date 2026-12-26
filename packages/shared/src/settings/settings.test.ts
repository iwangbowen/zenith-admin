import { describe, expect, expectTypeOf, it } from 'vitest';
import * as z from 'zod';
import { stripDefaultsDeep } from '../core/validation';
import {
  mySettingsSchema,
  publicSettingsSchema,
  settingsContract,
  settingsGetOp,
  settingsUpdateOp,
  type SettingsEnvelope,
  type SettingsWriteBody,
} from './contracts';
import { identitySecuritySettingsSchema, validatePassword } from './modules/identity-security';
import { isIpOrCidr } from './modules/ip-access';
import { describeSettingsFields } from './definition';
import {
  parseSettingsOverrides,
  removeSettingsOverride,
  setSettingsOverride,
  stableSettingsSerialize,
} from './overrides';
import {
  SETTINGS_MODULE_KEYS,
  SETTINGS_MODULE_PATHS,
  SETTINGS_MODULES,
  settingsLeafPaths,
  settingsModuleBySlug,
  validateSettingsRegistry,
  type SettingsOf,
} from './registry';
import {
  diffSettings,
  mergeSettingsLayers,
  pickSettingsFields,
  resolveSettings,
  settingsModuleHasVisibility,
  settingsOverriddenPaths,
} from './resolve';

describe('settings registry', () => {
  it('登录验证码提供方默认 math，并进入公开设置投影', () => {
    const defaults = SETTINGS_MODULES.auth.schema.parse({});
    expect(defaults.captchaProvider).toBe('math');
    expect(publicSettingsSchema.shape.auth.shape.captchaProvider).toBeDefined();
    expect(mySettingsSchema.shape.auth.shape.captchaProvider).toBeDefined();
  });

  it('通过全部启动自检（默认文档可解析且幂等、无敏感字段名、路径唯一）', () => {
    expect(validateSettingsRegistry()).toEqual([]);
  });

  it('每个模块 parse({}) 得到完整默认文档，且再解析一次不变', () => {
    for (const key of SETTINGS_MODULE_KEYS) {
      const schema = SETTINGS_MODULES[key].schema;
      const defaults = schema.parse({});
      expect(schema.parse(defaults)).toEqual(defaults);
      // 叶子字段全部有值（没有 undefined 漏网）
      for (const path of settingsLeafPaths(schema)) {
        const value = path.split('.').reduce<unknown>((acc, seg) => (acc as Record<string, unknown>)[seg], defaults);
        expect(value, `${key}.${path}`).not.toBeUndefined();
      }
    }
  });

  it('被后台任务读取的模块必须是平台级', () => {
    // member-housekeeping / wiki governance / terminal 清理任务都在无请求上下文下读取；
    // drive 为租户级：其后台任务与匿名入口均显式按行上的 tenantId 读取（见 drive-settings.service）
    for (const key of [
      'member',
      'wiki',
      'terminal',
      'ai',
      'files',
      'ui',
      'auth',
      'ipAccess',
      'rules',
      'workflow',
    ] as const) {
      expect(SETTINGS_MODULES[key].scope, key).toBe('platform');
    }
    expect(SETTINGS_MODULES.identitySecurity.scope).toBe('tenant');
    expect(SETTINGS_MODULES.payment.scope).toBe('tenant');
    expect(SETTINGS_MODULES.drive.scope).toBe('tenant');
  });

  it('路径片段与模块 key 可互查', () => {
    expect(settingsModuleBySlug('identity-security')).toBe('identitySecurity');
    expect(settingsModuleBySlug('nope')).toBeNull();
    expect(SETTINGS_MODULE_PATHS.ipAccess).toBe('/ip-access');
  });

  it('password 作为分组名合法：敏感词检查只看叶子', () => {
    expect(settingsLeafPaths(identitySecuritySettingsSchema)).toContain('password.minLength');
    expect(settingsLeafPaths(identitySecuritySettingsSchema)).not.toContain('password');
  });
});

describe('resolveSettings', () => {
  it('按 默认 ← 平台 ← 租户 逐层覆盖，嵌套对象递归、数组整体替换', () => {
    const merged = mergeSettingsLayers({ a: { x: 1, y: 2 }, list: [1, 2] }, { a: { y: 3 }, list: [9] });
    expect(merged).toEqual({ a: { x: 1, y: 3 }, list: [9] });

    const resolved = resolveSettings('identitySecurity', [
      { loginChallenge: { maxAttemptsPerSource: 5 } },
      { loginChallenge: { windowMinutes: 60 }, mfa: { enabled: true } },
    ]);
    expect(resolved.degraded).toBe(false);
    expect(resolved.value.loginChallenge).toEqual({
      maxAttemptsPerSource: 5,
      sourceLimit: 5,
      windowMinutes: 60,
      alert: { enabled: true, sourceThreshold: 3, failureThreshold: 60 },
    });
    expect(resolved.value.mfa.enabled).toBe(true);
    expect(resolved.value.password.minLength).toBe(6);
  });

  it('存量字段不合规时剔除该字段并降级，而不是抛错', () => {
    const resolved = resolveSettings('identitySecurity', [
      { loginChallenge: { maxAttemptsPerSource: 'many', windowMinutes: 45 } },
    ]);
    expect(resolved.degraded).toBe(true);
    expect(resolved.droppedPaths).toEqual(['loginChallenge.maxAttemptsPerSource']);
    expect(resolved.value.loginChallenge).toEqual({
      maxAttemptsPerSource: 30,
      sourceLimit: 5,
      windowMinutes: 45,
      alert: { enabled: true, sourceThreshold: 3, failureThreshold: 60 },
    });
  });

  it('整体不可解析时回退纯默认文档', () => {
    const resolved = resolveSettings('ui', [{ watermark: 'oops' }]);
    expect(resolved.degraded).toBe(true);
    expect(resolved.value).toEqual(SETTINGS_MODULES.ui.schema.parse({}));
  });

  it('文档值差仅保留不同叶子，不承担覆盖关系推导', () => {
    const inherited = SETTINGS_MODULES.identitySecurity.schema.parse({});
    const effective: SettingsOf<'identitySecurity'> = {
      ...inherited,
      loginChallenge: { ...inherited.loginChallenge, maxAttemptsPerSource: 3 },
      mfa: { ...inherited.mfa },
    };
    const own = diffSettings(effective, inherited);
    expect(own).toEqual({ loginChallenge: { maxAttemptsPerSource: 3 } });
    expect(settingsOverriddenPaths(own)).toEqual(['loginChallenge.maxAttemptsPerSource']);
    expect(diffSettings(inherited, inherited)).toEqual({});
  });

  it('按可见性投影顶层字段', () => {
    const effective = SETTINGS_MODULES.identitySecurity.schema.parse({});
    expect(Object.keys(pickSettingsFields('identitySecurity', effective, ['public']))).toEqual(['password']);
    expect(Object.keys(pickSettingsFields('identitySecurity', effective, ['admin']))).toEqual([
      'loginChallenge',
      'mfa',
      'risk',
    ]);
    expect(settingsModuleHasVisibility('ui', ['authenticated'])).toBe(true);
    expect(settingsModuleHasVisibility('drive', ['public'])).toBe(false);
    expect(settingsModuleHasVisibility('drive', ['authenticated'])).toBe(true);
    expect(settingsModuleHasVisibility('files', ['authenticated'])).toBe(true);
    expect(settingsModuleHasVisibility('ipAccess', ['public', 'authenticated'])).toBe(false);
  });
});

describe('stripDefaultsDeep', () => {
  const read = z
    .object({
      flag: z.boolean().default(false).meta({ title: '开关' }),
      nested: z.object({ n: z.int().min(1).default(3) }).prefault({}),
      list: z
        .array(z.string())
        .max(2)
        .default(() => []),
    })
    .meta({ id: 'StripDemo' });
  const write = stripDefaultsDeep(read, { strictObjects: true });

  it('派生 schema 全字段必填、无默认值、未知键拒绝，校验与说明保留', () => {
    expect(write.safeParse({}).success).toBe(false);
    expect(write.safeParse({ flag: true, nested: { n: 2 }, list: ['a'] }).success).toBe(true);
    expect(write.safeParse({ flag: true, nested: {}, list: [] }).success).toBe(false);
    expect(write.safeParse({ flag: true, nested: { n: 0 }, list: [] }).success).toBe(false);
    expect(write.safeParse({ flag: true, nested: { n: 1 }, list: ['a', 'b', 'c'] }).success).toBe(false);
    expect(write.safeParse({ flag: true, nested: { n: 1 }, list: [], extra: 1 }).success).toBe(false);
    const json = JSON.stringify(z.toJSONSchema(write, { unrepresentable: 'any' }));
    expect(json).not.toContain('"default"');
    expect(json).toContain('"title":"开关"');
    // 不复制 id：与源 schema 的注册表条目不冲突
    expect(write.meta()?.id).toBeUndefined();
  });
});

describe('settingsContract', () => {
  it('每个模块都有字面量路径的 get / update 操作', () => {
    for (const key of SETTINGS_MODULE_KEYS) {
      const get = settingsGetOp(key);
      const update = settingsUpdateOp(key);
      expect(get.method).toBe('get');
      expect(update.method).toBe('put');
      expect(get.fullPath).toBe(`/api/settings${SETTINGS_MODULE_PATHS[key]}`);
      expect(update.fullPath).toBe(get.fullPath);
      expect(get.public).toBe(false);
    }
    expect(settingsContract.public.public).toBe(true);
    expect(settingsContract.me.public).toBe(false);
    expect(settingsContract.list.fullPath).toBe('/api/settings');
  });

  it('PUT 请求体不含 default，baseToken + 显式覆盖必填，空覆盖表示全量继承', () => {
    for (const key of SETTINGS_MODULE_KEYS) {
      const body = settingsUpdateOp(key).body;
      const json = JSON.stringify(z.toJSONSchema(body, { unrepresentable: 'any' }));
      // 枚举值可以叫 default（例如表格密度），这里只禁止 JSON Schema 的默认值关键字。
      expect(json, key).not.toContain('"default":');
      expect(body.safeParse({ baseToken: 'revision-fingerprint', overrides: {} }).success, key).toBe(true);
      expect(body.safeParse({ baseToken: 'revision-fingerprint' }).success, key).toBe(false);
      expect(body.safeParse({ overrides: {} }).success, key).toBe(false);
      expect(body.safeParse({ version: 0, data: {} }).success, key).toBe(false);
    }
  });

  it('public / me 投影与注册表 visibility 声明一致', () => {
    const publicKeys = Object.fromEntries(
      Object.entries(publicSettingsSchema.shape).map(([module, schema]) => [
        module,
        Object.keys((schema as z.ZodObject).shape).sort(),
      ]),
    );
    const expectedPublic: Record<string, string[]> = {};
    const expectedMe: Record<string, string[]> = {};
    for (const key of SETTINGS_MODULE_KEYS) {
      const visibility = SETTINGS_MODULES[key].visibility ?? {};
      const pub = Object.entries(visibility)
        .filter(([, v]) => v === 'public')
        .map(([f]) => f)
        .sort();
      const me = Object.entries(visibility)
        .filter(([, v]) => v === 'public' || v === 'authenticated')
        .map(([f]) => f)
        .sort();
      if (pub.length) expectedPublic[key] = pub;
      if (me.length) expectedMe[key] = me;
    }
    expect(publicKeys).toEqual(expectedPublic);

    const meKeys = Object.fromEntries(
      Object.entries(mySettingsSchema.shape).map(([module, schema]) => {
        const inner = schema instanceof z.ZodOptional ? (schema.def.innerType as z.ZodObject) : (schema as z.ZodObject);
        return [module, Object.keys(inner.shape).sort()];
      }),
    );
    expect(meKeys).toEqual(expectedMe);
    // 带 License 门控的模块在 me 中必须是 optional，无门控的必须必填
    for (const [module, schema] of Object.entries(mySettingsSchema.shape)) {
      const gated = SETTINGS_MODULES[module as keyof typeof SETTINGS_MODULES].feature !== undefined;
      expect(schema instanceof z.ZodOptional, module).toBe(gated);
    }
  });

  it('类型：读取信封的 effective 与模块类型一致', () => {
    expectTypeOf<SettingsEnvelope<'drive'>['effective']>().toEqualTypeOf<SettingsOf<'drive'>>();
    expectTypeOf<SettingsEnvelope<'drive'>['effective']['blockedExtensions']>().toEqualTypeOf<string[]>();
  });

  it('类型：显式信封 / 写入体接口与契约 zod 输出一致（两处不漂移）', () => {
    expectTypeOf<z.output<typeof settingsContract.getDrive.response>>().toEqualTypeOf<SettingsEnvelope<'drive'>>();
    expectTypeOf<z.output<typeof settingsContract.getIdentitySecurity.response>>().toEqualTypeOf<
      SettingsEnvelope<'identitySecurity'>
    >();
    expectTypeOf<z.input<typeof settingsContract.updateDrive.body>>().toEqualTypeOf<SettingsWriteBody<'drive'>>();
    expectTypeOf<z.input<typeof settingsContract.updateIdentitySecurity.body>>().toEqualTypeOf<
      SettingsWriteBody<'identitySecurity'>
    >();
  });
});

describe('explicit settings overrides', () => {
  it('等于上级的显式叶子仍保留，其它默认值不被填入', () => {
    expect(parseSettingsOverrides('identitySecurity', { password: { minLength: 6 } })).toEqual({
      password: { minLength: 6 },
    });
    expect(parseSettingsOverrides('identitySecurity', { password: {} })).toEqual({});
  });

  it('拒绝未知路径、错误叶子类型与非法范围，数组整体校验', () => {
    expect(() => parseSettingsOverrides('identitySecurity', { password: { unknown: true } })).toThrow(z.ZodError);
    expect(() => parseSettingsOverrides('identitySecurity', { password: { minLength: 0 } })).toThrow(z.ZodError);
    expect(() => parseSettingsOverrides('identitySecurity', { password: null })).toThrow(z.ZodError);
    expect(() => parseSettingsOverrides('files', { allowedMimeTypes: [123] })).toThrow(z.ZodError);
  });

  it('设置和删除深层覆盖均不可变，删除最后一项时清理空父分组', () => {
    const original = { password: { minLength: 6 }, mfa: { enabled: true } };
    const next = setSettingsOverride(original, 'password.requireUppercase', true);
    expect(original).toEqual({ password: { minLength: 6 }, mfa: { enabled: true } });
    expect(next).toEqual({ password: { minLength: 6, requireUppercase: true }, mfa: { enabled: true } });
    expect(removeSettingsOverride(original, 'password.minLength')).toEqual({ mfa: { enabled: true } });
    expect(removeSettingsOverride(original, 'password')).toEqual({ mfa: { enabled: true } });
  });

  it('覆盖写入不共享数组引用，拒绝原型链和空路径片段', () => {
    const list = ['image/*'];
    const overrides = setSettingsOverride({}, 'allowedMimeTypes', list);
    list.push('video/*');
    expect(overrides).toEqual({ allowedMimeTypes: ['image/*'] });
    for (const path of ['__proto__.polluted', 'constructor.prototype.x', '', 'a..b']) {
      expect(() => setSettingsOverride({}, path, true)).toThrow();
      expect(() => removeSettingsOverride({}, path)).toThrow();
    }
  });

  it('对象键重排不影响指纹，数组排序仍有意义，undefined 有确定表示', () => {
    expect(stableSettingsSerialize({ a: 1, b: { x: 2, y: 3 } })).toBe(
      stableSettingsSerialize({ b: { y: 3, x: 2 }, a: 1 }),
    );
    expect(stableSettingsSerialize([1, 2])).not.toBe(stableSettingsSerialize([2, 1]));
    expect(stableSettingsSerialize(undefined)).toBe('undefined');
  });

  it('叶子描述带分组中文名称与枚举选项', () => {
    const fields = describeSettingsFields('identitySecurity');
    expect(fields.find((field) => field.path === 'password.minLength')?.title).toBe('密码策略 / 密码最小长度');
    expect(fields.find((field) => field.path === 'mfa.mode')?.enumValues).toEqual(['off', 'optional', 'required']);
  });
});

describe('module helpers', () => {
  it('validatePassword 按策略返回文案', () => {
    const policy = SETTINGS_MODULES.identitySecurity.schema.parse({}).password;
    expect(validatePassword('12345', policy)).toContain('6');
    expect(validatePassword('123456', policy)).toBeNull();
    expect(validatePassword('abcdef', { ...policy, requireUppercase: true })).toContain('大写');
    expect(validatePassword('Abcdef', { ...policy, requireUppercase: true, requireSpecialChar: true })).toContain(
      '特殊',
    );
    expect(validatePassword('Abcde!', { ...policy, requireUppercase: true, requireSpecialChar: true })).toBeNull();
  });

  it('isIpOrCidr 接受 IPv4 / IPv6 / CIDR，拒绝垃圾输入', () => {
    expect(isIpOrCidr('10.0.0.1')).toBe(true);
    expect(isIpOrCidr('10.0.0.0/8')).toBe(true);
    expect(isIpOrCidr('256.0.0.1')).toBe(false);
    expect(isIpOrCidr('10.0.0.0/33')).toBe(false);
    expect(isIpOrCidr('::1')).toBe(true);
    expect(isIpOrCidr('fe80::/10')).toBe(true);
    expect(isIpOrCidr('not-an-ip')).toBe(false);
    expect(isIpOrCidr('')).toBe(false);
  });
});
