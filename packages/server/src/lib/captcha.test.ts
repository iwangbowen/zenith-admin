/**
 * 登录图形验证码单测。
 *
 * 验证码答案 / 滑块目标位置存 Redis，各 api 节点共享；一次校验即消费。
 * 这里不依赖真实 Redis，使用内存 Map 模拟 setex / getdel，并校验 TTL、序列化与 fail-closed。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import redis from './redis';
import {
  generateCaptcha,
  hasCaptchaAnswer,
  verifyCaptcha,
  verifySliderCaptchaAndIssueToken,
  resolveCaptchaComplexity,
  resolveCaptchaProvider,
} from './captcha';

const state = vi.hoisted(() => ({ store: new Map<string, string>() }));

vi.mock('./redis', () => ({
  default: {
    setex: vi.fn(async (key: string, _ttl: number, value: string) => {
      state.store.set(key, value);
      return 'OK';
    }),
    getdel: vi.fn(async (key: string) => {
      const value = state.store.get(key) ?? null;
      state.store.delete(key);
      return value;
    }),
  },
}));

vi.mock('../config', () => ({ config: { redis: { keyPrefix: 'zenith:' } } }));

const redisMock = vi.mocked(redis);

beforeEach(() => {
  state.store.clear();
  vi.clearAllMocks();
});

function storedMathAnswer(): string {
  const raw = redisMock.setex.mock.calls.at(-1)?.[2] as string;
  const parsed = JSON.parse(raw) as { provider: string; answer: string };
  expect(parsed.provider).toBe('math');
  return parsed.answer;
}

function storedSliderTarget(): { targetX: number; tolerance: number } {
  const raw = redisMock.setex.mock.calls.at(-1)?.[2] as string;
  const parsed = JSON.parse(raw) as { provider: string; targetX: number; tolerance: number };
  expect(parsed.provider).toBe('slider');
  return parsed;
}

describe('captcha', () => {
  it('算术验证码：返回 id 与 SVG，并把答案 JSON 以 5 分钟 TTL 写入 Redis', async () => {
    const challenge = await generateCaptcha('math');

    expect(challenge.provider).toBe('math');
    expect(challenge.captchaId).toBeTruthy();
    expect(challenge.svg).toContain('<svg');
    expect(challenge.slider).toBeNull();
    expect(redisMock.setex).toHaveBeenCalledTimes(1);
    const [key, ttl, answer] = redisMock.setex.mock.calls[0];
    expect(key).toBe(`zenith:captcha:${challenge.captchaId}`);
    expect(ttl).toBe(5 * 60);
    const parsed = JSON.parse(String(answer)) as { provider: string; answer: string };
    expect(parsed.provider).toBe('math');
    expect(parsed.answer).toBeTruthy();
  });

  it('各复杂度档位都能生成算术验证码', async () => {
    for (const level of ['low', 'medium', 'high'] as const) {
      const challenge = await generateCaptcha('math', level);
      expect(challenge.svg).toContain('<svg');
    }
  });

  it('滑动验证码：返回背景图与拼图块，不泄漏目标坐标与容错', async () => {
    const challenge = await generateCaptcha('slider', 'medium');

    expect(challenge.provider).toBe('slider');
    expect(challenge.svg).toBe('');
    expect(challenge.slider).not.toBeNull();
    expect(challenge.slider?.image).toMatch(/^data:image\/png;base64,/);
    expect(challenge.slider?.pieceImage).toMatch(/^data:image\/png;base64,/);
    expect(challenge.slider).toMatchObject({ width: 320, height: 160, pieceSize: 44 });
    expect(challenge.slider?.pieceTop).toBeGreaterThanOrEqual(12);
    expect(Object.keys(challenge.slider ?? {}).sort()).toEqual([
      'height',
      'image',
      'pieceImage',
      'pieceSize',
      'pieceTop',
      'width',
    ]);

    const stored = storedSliderTarget();
    expect(stored.targetX).toBeGreaterThanOrEqual(44);
    expect(stored.targetX).toBeLessThanOrEqual(320 - 44);
    expect(stored.tolerance).toBeGreaterThan(0);
    const [key, ttl] = redisMock.setex.mock.calls[0];
    expect(key).toBe(`zenith:captcha:${challenge.captchaId}`);
    expect(ttl).toBe(5 * 60);
  });

  it('复杂度与 provider 非法值回退默认值', () => {
    expect(resolveCaptchaComplexity('low')).toBe('low');
    expect(resolveCaptchaComplexity('invalid')).toBe('medium');
    expect(resolveCaptchaComplexity(undefined)).toBe('medium');
    expect(resolveCaptchaProvider('slider')).toBe('slider');
    expect(resolveCaptchaProvider('invalid')).toBe('math');
    expect(resolveCaptchaProvider(undefined)).toBe('math');
  });

  it('算术验证码答案正确即通过，且一次性消费（同一 id 不能复用）', async () => {
    const { captchaId } = await generateCaptcha('math');
    const answer = storedMathAnswer();

    expect(await verifyCaptcha({ captchaId, captchaCode: answer })).toBe(true);
    expect(await verifyCaptcha({ captchaId, captchaCode: answer })).toBe(false);
  });

  it('算术验证码大小写与首尾空格不影响判定；错误答案返回 false', async () => {
    const { captchaId } = await generateCaptcha('math');
    const answer = storedMathAnswer();

    expect(await verifyCaptcha({ captchaId, captchaCode: ` ${answer.toUpperCase()} ` })).toBe(true);
    expect(await verifyCaptcha({ captchaId: 'non-existent-id', captchaCode: '42' })).toBe(false);
  });

  it('滑动验证码在容差内通过、超差失败，并校验最小耗时', async () => {
    const first = await generateCaptcha('slider', 'medium');
    const stored = storedSliderTarget();
    expect(
      await verifyCaptcha({
        captchaId: first.captchaId,
        captchaOffset: stored.targetX + stored.tolerance,
        captchaDurationMs: 600,
      }),
    ).toBe(true);
    expect(await verifyCaptcha({ captchaId: first.captchaId, captchaOffset: stored.targetX })).toBe(false);

    const second = await generateCaptcha('slider', 'medium');
    const secondTarget = storedSliderTarget();
    expect(
      await verifyCaptcha({
        captchaId: second.captchaId,
        captchaOffset: secondTarget.targetX + secondTarget.tolerance + 1,
        captchaDurationMs: 600,
      }),
    ).toBe(false);

    const third = await generateCaptcha('slider', 'medium');
    const thirdTarget = storedSliderTarget();
    expect(
      await verifyCaptcha({
        captchaId: third.captchaId,
        captchaOffset: thirdTarget.targetX,
        captchaDurationMs: 100,
      }),
    ).toBe(false);

    const fourth = await generateCaptcha('slider', 'medium');
    expect(await verifyCaptcha({ captchaId: fourth.captchaId })).toBe(false);
  });

  it('id 或答案缺失时直接失败，不读取 Redis', async () => {
    expect(await verifyCaptcha({ captchaId: '', captchaCode: '42' })).toBe(false);
    const { captchaId } = await generateCaptcha('math');
    expect(await verifyCaptcha({ captchaId, captchaCode: '' })).toBe(false);
    expect(await verifyCaptcha({ captchaId })).toBe(false);
    expect(redisMock.getdel).not.toHaveBeenCalled();
  });

  it('滑块松手预校验签发绑定 captchaId 的一次性凭证，凭证可登录一次', async () => {
    const { captchaId } = await generateCaptcha('slider', 'medium');
    const stored = storedSliderTarget();

    const token = await verifySliderCaptchaAndIssueToken({
      captchaId,
      captchaOffset: stored.targetX,
      captchaDurationMs: 600,
    });
    expect(token).toBeTruthy();
    const [proofKey, proofTtl, proofValue] = redisMock.setex.mock.calls.at(-1) ?? [];
    expect(proofKey).toBe(`zenith:captcha:proof:${token}`);
    expect(proofTtl).toBe(5 * 60);
    expect(proofValue).toBe(captchaId);
    expect(hasCaptchaAnswer({ captchaId, captchaToken: token })).toBe(true);
    // 凭证与签发时的 captchaId 绑定，换了挑战 id 不能复用
    expect(await verifyCaptcha({ captchaId: 'other-id', captchaToken: token })).toBe(false);

    const second = await generateCaptcha('slider', 'medium');
    const secondTarget = storedSliderTarget();
    const secondToken = await verifySliderCaptchaAndIssueToken({
      captchaId: second.captchaId,
      captchaOffset: secondTarget.targetX,
      captchaDurationMs: 600,
    });
    expect(secondToken).toBeTruthy();
    expect(await verifyCaptcha({ captchaId: second.captchaId, captchaToken: secondToken })).toBe(true);
    expect(await verifyCaptcha({ captchaId: second.captchaId, captchaToken: secondToken })).toBe(false);
  });

  it('滑块预校验偏移错误不签发凭证，且原挑战已消费', async () => {
    const { captchaId } = await generateCaptcha('slider', 'medium');
    const stored = storedSliderTarget();
    expect(
      await verifySliderCaptchaAndIssueToken({
        captchaId,
        captchaOffset: stored.targetX + stored.tolerance + 1,
        captchaDurationMs: 600,
      }),
    ).toBeNull();
    // 仅生成挑战时写入一次 setex，失败不应再写凭证
    expect(redisMock.setex).toHaveBeenCalledTimes(1);
    expect(
      await verifySliderCaptchaAndIssueToken({
        captchaId,
        captchaOffset: stored.targetX,
        captchaDurationMs: 600,
      }),
    ).toBeNull();
  });

  it('算术题挑战不能通过滑块预校验签发凭证', async () => {
    const { captchaId } = await generateCaptcha('math');
    expect(
      await verifySliderCaptchaAndIssueToken({
        captchaId,
        captchaOffset: 120,
        captchaDurationMs: 600,
      }),
    ).toBeNull();
  });

  it('Redis 损坏或不可用时按校验失败处理，不向登录链路抛异常', async () => {
    redisMock.getdel.mockResolvedValueOnce('not-json');
    expect(await verifyCaptcha({ captchaId: 'broken-id', captchaCode: '42' })).toBe(false);
    redisMock.getdel.mockRejectedValueOnce(new Error('redis down'));
    expect(await verifyCaptcha({ captchaId: 'any-id', captchaCode: '42' })).toBe(false);
  });
});
