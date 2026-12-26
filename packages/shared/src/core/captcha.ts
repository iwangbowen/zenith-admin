import * as z from 'zod';

/** 登录图形验证码提供方：本地算术题或本地滑动拼图 */
export const CAPTCHA_PROVIDERS = ['math', 'slider'] as const;
export type CaptchaProvider = (typeof CAPTCHA_PROVIDERS)[number];

export const sliderCaptchaPayloadSchema = z
  .object({
    image: z.string().meta({ description: '背景图 data URL（含目标缺口）' }),
    pieceImage: z.string().meta({ description: '拼图块 data URL' }),
    width: z.int().positive().meta({ example: 320 }),
    height: z.int().positive().meta({ example: 160 }),
    pieceSize: z.int().positive().meta({ example: 44 }),
    pieceTop: z.int().nonnegative().meta({ description: '拼图块纵向位置（像素）' }),
  })
  .meta({ id: 'SliderCaptchaPayload' });

export type SliderCaptchaPayload = z.infer<typeof sliderCaptchaPayloadSchema>;

/** 验证码挑战的公共载荷：算术题返回 svg，滑块返回 slider，另一字段为 null/空 */
export const captchaChallengeSchema = z
  .object({
    provider: z.enum(CAPTCHA_PROVIDERS).meta({ example: 'slider' }),
    captchaId: z.string().meta({ example: 'uuid-xxx' }),
    svg: z.string().meta({ example: '<svg>...</svg>' }),
    slider: sliderCaptchaPayloadSchema.nullable(),
  })
  .meta({ id: 'CaptchaChallenge' });

export type CaptchaChallenge = z.infer<typeof captchaChallengeSchema>;
