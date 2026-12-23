import { describe, expect, it } from 'vitest';
import {
  createMpAccountSchema,
  createMpAutoReplySchema,
  createMpBroadcastSchema,
  createMpDraftSchema,
  createMpKfAccountSchema,
  getMpJsConfigSchema,
  saveMpMenuSchema,
  updateMpConditionalMenuSchema,
  updateMpKfAccountSchema,
  validateMpMenuButtons,
} from './validation';

const AES43 = 'Ab3'.repeat(14) + 'A'; // 43 chars

describe('公众号账号创建校验', () => {
  const base = { name: '测试号', appId: 'wxdemo1', appSecret: 's'.repeat(8), token: 'token123' };

  it('明文模式免 AESKey', () => {
    expect(createMpAccountSchema.safeParse({ ...base, encryptMode: 'plaintext' }).success).toBe(true);
  });

  it('安全模式缺 AESKey 应拒绝', () => {
    expect(createMpAccountSchema.safeParse({ ...base, encryptMode: 'safe' }).success).toBe(false);
  });

  it('安全模式短 AESKey 应拒绝', () => {
    expect(createMpAccountSchema.safeParse({ ...base, encryptMode: 'compatible', encodingAesKey: 'abc' }).success).toBe(
      false,
    );
  });

  it('安全模式 43 位 AESKey 通过', () => {
    expect(createMpAccountSchema.safeParse({ ...base, encryptMode: 'safe', encodingAesKey: AES43 }).success).toBe(true);
  });

  it('AESKey 空串在明文模式归一为未填', () => {
    const r = createMpAccountSchema.safeParse({ ...base, encryptMode: 'plaintext', encodingAesKey: '' });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.encodingAesKey).toBeUndefined();
  });

  it('qrCodeUrl 拒绝 javascript: 协议', () => {
    expect(createMpAccountSchema.safeParse({ ...base, qrCodeUrl: 'javascript:alert(1)' }).success).toBe(false);
  });
});

describe('自动回复校验', () => {
  it('非法正则应拒绝', () => {
    const r = createMpAutoReplySchema.safeParse({
      accountId: 1,
      replyType: 'keyword',
      keyword: '[未闭合',
      matchType: 'regex',
      contentType: 'text',
      content: 'x',
    });
    expect(r.success).toBe(false);
  });

  it('合法正则通过', () => {
    const r = createMpAutoReplySchema.safeParse({
      accountId: 1,
      replyType: 'keyword',
      keyword: '^你好$',
      matchType: 'regex',
      contentType: 'text',
      content: 'x',
    });
    expect(r.success).toBe(true);
  });

  it('图片回复缺素材应拒绝', () => {
    const r = createMpAutoReplySchema.safeParse({
      accountId: 1,
      replyType: 'keyword',
      keyword: '图',
      matchType: 'contain',
      contentType: 'image',
      content: 'x',
    });
    expect(r.success).toBe(false);
  });
});

describe('菜单按钮校验', () => {
  it('schema 拒绝非法按钮类型', () => {
    expect(saveMpMenuSchema.safeParse({ accountId: 1, buttons: [{ name: 'x', type: 'teleport' }] }).success).toBe(
      false,
    );
  });

  it('空串 type 归一为未设置（父级菜单）', () => {
    const r = saveMpMenuSchema.safeParse({
      accountId: 1,
      buttons: [{ name: '父级', type: '', sub_button: [{ name: '子', type: 'view', url: 'https://example.com' }] }],
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.buttons[0].type).toBeUndefined();
  });

  it('草稿模式允许 click 缺 key，发布模式拒绝', () => {
    const buttons = [{ name: '点', type: 'click' }];
    expect(validateMpMenuButtons(buttons, false)).toBeNull();
    expect(validateMpMenuButtons(buttons, true)).toContain('缺少 key');
  });

  it('三级嵌套在两种模式下都拒绝', () => {
    const buttons = [{ name: 'a', sub_button: [{ name: 'b', sub_button: [{ name: 'c', type: 'click', key: 'K' }] }] }];
    expect(validateMpMenuButtons(buttons, false)).toContain('仅支持两级');
    expect(validateMpMenuButtons(buttons, true)).toContain('仅支持两级');
  });

  it('发布模式 view 缺 url 应拒绝', () => {
    expect(validateMpMenuButtons([{ name: 'v', type: 'view', url: '' }], true)).toContain('url');
  });

  it('个性化菜单更新空 matchRule 应拒绝', () => {
    expect(updateMpConditionalMenuSchema.safeParse({ matchRule: {} }).success).toBe(false);
  });
});

describe('群发 / 草稿 / JS-SDK / 客服校验', () => {
  it('scheduledAt 非法时间应拒绝', () => {
    const r = createMpBroadcastSchema.safeParse({
      accountId: 1,
      msgType: 'text',
      target: 'all',
      content: 'x',
      scheduledAt: 'not-a-date',
    });
    expect(r.success).toBe(false);
  });

  it('草稿超过 8 篇应拒绝', () => {
    const articles = Array.from({ length: 9 }, (_, i) => ({ title: `t${i}`, content: 'x' }));
    expect(createMpDraftSchema.safeParse({ accountId: 1, articles }).success).toBe(false);
    expect(createMpDraftSchema.safeParse({ accountId: 1, articles: articles.slice(0, 8) }).success).toBe(true);
  });

  it('JS-SDK url 拒绝 javascript: 与相对路径', () => {
    expect(getMpJsConfigSchema.safeParse({ accountId: 1, url: 'javascript:alert(1)' }).success).toBe(false);
    expect(getMpJsConfigSchema.safeParse({ accountId: 1, url: '/page' }).success).toBe(false);
    expect(getMpJsConfigSchema.safeParse({ accountId: 1, url: 'https://example.com/p#frag' }).success).toBe(true);
  });

  it('客服账号须为 账号@微信号 格式', () => {
    expect(
      createMpKfAccountSchema.safeParse({ accountId: 1, kfAccount: 'not-an-account', nickname: '客服' }).success,
    ).toBe(false);
    expect(
      createMpKfAccountSchema.safeParse({ accountId: 1, kfAccount: 'kf1@gh_demo', nickname: '客服' }).success,
    ).toBe(true);
  });

  it('客服更新须至少一项变更，可单独改 status', () => {
    expect(updateMpKfAccountSchema.safeParse({}).success).toBe(false);
    expect(updateMpKfAccountSchema.safeParse({ status: 'disabled' }).success).toBe(true);
  });
});
