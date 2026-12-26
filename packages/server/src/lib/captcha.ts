import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import type { CaptchaChallenge, CaptchaProvider, SliderCaptchaPayload } from '@zenith/shared/core';
import type { CaptchaComplexity } from '@zenith/shared/settings';
import redis from './redis';
import { config } from '../config';
import { createSliderCaptcha } from './captcha-slider';

/**
 * 登录图形验证码：算术验证码与滑动拼图共用同一 Redis 挑战通道。
 *
 * 答案 / 目标位置存 Redis，任何 api 节点都能读取校验；校验一次性消费挑战。
 * 所有失败（缺少、过期、解析失败、Redis 异常、校验不匹配）均 fail-closed。
 */

const CAPTCHA_PREFIX = `${config.redis.keyPrefix}captcha:`;

/** 验证码有效期（秒） */
export const CAPTCHA_TTL_SECONDS = 5 * 60;

/** 滑动拼图最短提交耗时，防止脚本瞬时提交 */
const SLIDER_MIN_DURATION_MS = 120;

type StoredCaptcha =
  | { provider: 'math'; answer: string }
  | { provider: 'slider'; targetX: number; tolerance: number; issuedAt: number };

// 惰性加载：svg-captcha 的 opentype.js 字体解析器，仅生成验证码时加载
const require = createRequire(import.meta.url);
let svgCaptchaModule: typeof import('svg-captcha') | null = null;
function loadSvgCaptcha(): typeof import('svg-captcha') {
  svgCaptchaModule ??= require('svg-captcha') as typeof import('svg-captcha');
  return svgCaptchaModule;
}

const COMPLEXITY_PRESETS: Record<
  CaptchaComplexity,
  { mathMin: number; mathMax: number; mathOperator: string; noise: number }
> = {
  low: { mathMin: 1, mathMax: 9, mathOperator: '+', noise: 1 },
  medium: { mathMin: 1, mathMax: 20, mathOperator: '+-', noise: 3 },
  high: { mathMin: 1, mathMax: 30, mathOperator: '+-', noise: 7 },
};

/** Normalize an arbitrary config value into a valid complexity level (fallback: medium) */
export function resolveCaptchaComplexity(value?: string): CaptchaComplexity {
  return value === 'low' || value === 'high' ? value : 'medium';
}

export function resolveCaptchaProvider(value?: string): CaptchaProvider {
  return value === 'slider' ? 'slider' : 'math';
}

function storeChallenge(captchaId: string, payload: StoredCaptcha): Promise<unknown> {
  return redis.setex(`${CAPTCHA_PREFIX}${captchaId}`, CAPTCHA_TTL_SECONDS, JSON.stringify(payload));
}

function parseStored(raw: string | null): StoredCaptcha | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredCaptcha> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.provider === 'math' && typeof parsed.answer === 'string') {
      return { provider: 'math', answer: parsed.answer };
    }
    if (
      parsed.provider === 'slider' &&
      typeof parsed.targetX === 'number' &&
      Number.isFinite(parsed.targetX) &&
      typeof parsed.tolerance === 'number' &&
      Number.isFinite(parsed.tolerance) &&
      typeof parsed.issuedAt === 'number' &&
      Number.isFinite(parsed.issuedAt)
    ) {
      return {
        provider: 'slider',
        targetX: parsed.targetX,
        tolerance: parsed.tolerance,
        issuedAt: parsed.issuedAt,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export interface GenerateCaptchaResult extends CaptchaChallenge {
  readonly provider: CaptchaProvider;
  readonly captchaId: string;
  readonly svg: string;
  readonly slider: SliderCaptchaPayload | null;
}

/** 生成验证码挑战；目标位置 / 答案只写入 Redis */
export async function generateCaptcha(
  provider: CaptchaProvider = 'math',
  complexity: CaptchaComplexity = 'medium',
): Promise<GenerateCaptchaResult> {
  const captchaId = crypto.randomUUID();
  if (provider === 'slider') {
    const slider = await createSliderCaptcha(complexity);
    await storeChallenge(captchaId, {
      provider: 'slider',
      targetX: slider.targetX,
      tolerance: slider.tolerance,
      issuedAt: Date.now(),
    });
    return {
      provider: 'slider',
      captchaId,
      svg: '',
      slider: {
        image: slider.image,
        pieceImage: slider.pieceImage,
        width: slider.width,
        height: slider.height,
        pieceSize: slider.pieceSize,
        pieceTop: slider.pieceTop,
      },
    };
  }

  const preset = COMPLEXITY_PRESETS[complexity];
  const captcha = loadSvgCaptcha().createMathExpr({
    ...preset,
    color: true,
    background: '#f0f0f0',
    width: 120,
    height: 40,
  });
  await storeChallenge(captchaId, { provider: 'math', answer: captcha.text });
  return {
    provider: 'math',
    captchaId,
    svg: captcha.data,
    slider: null,
  };
}

export interface VerifyCaptchaInput {
  readonly captchaId?: string | null;
  readonly captchaCode?: string | null;
  readonly captchaOffset?: number | null;
  readonly captchaDurationMs?: number | null;
}

export function hasCaptchaAnswer(input: VerifyCaptchaInput): boolean {
  const hasId = typeof input.captchaId === 'string' && input.captchaId.trim().length > 0;
  const hasCode = typeof input.captchaCode === 'string' && input.captchaCode.trim().length > 0;
  const hasOffset = typeof input.captchaOffset === 'number' && Number.isInteger(input.captchaOffset);
  return hasId && (hasCode || hasOffset);
}

/** 校验验证码（一次性消费）：算术题比对答案，滑块比对横向偏移与最小耗时 */
export async function verifyCaptcha(input: VerifyCaptchaInput | string, legacyCode?: string): Promise<boolean> {
  const normalized: VerifyCaptchaInput =
    typeof input === 'string' ? { captchaId: input, captchaCode: legacyCode } : input;
  const captchaId = normalized.captchaId?.trim();
  const code = typeof normalized.captchaCode === 'string' ? normalized.captchaCode.trim() : '';
  const offset = typeof normalized.captchaOffset === 'number' ? normalized.captchaOffset : null;
  if (!captchaId || (!code && offset === null)) return false;

  const expected = await redis.getdel(`${CAPTCHA_PREFIX}${captchaId}`).catch(() => null);
  const stored = parseStored(expected);
  if (!stored) return false;

  if (stored.provider === 'math') {
    if (!code) return false;
    return stored.answer.toLowerCase() === code.toLowerCase();
  }

  if (offset === null || !Number.isInteger(offset)) return false;
  if (Math.abs(offset - stored.targetX) > stored.tolerance) return false;
  if (typeof normalized.captchaDurationMs === 'number') {
    if (normalized.captchaDurationMs < SLIDER_MIN_DURATION_MS) return false;
    if (normalized.captchaDurationMs > CAPTCHA_TTL_SECONDS * 1000 + 10_000) return false;
  }
  return true;
}
