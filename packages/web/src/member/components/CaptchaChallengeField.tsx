import { Input } from '@douyinfe/semi-ui';
import type { LoginCaptchaChallenge } from '@zenith/shared/identity';
import SliderCaptcha, { type SliderCaptchaResult } from '@/components/captcha/SliderCaptcha';

interface CaptchaChallengeFieldProps {
  challenge: LoginCaptchaChallenge;
  value: string;
  onChange: (value: string) => void;
  onSliderChange: (value: SliderCaptchaResult) => void;
  onSliderRelease?: (value: SliderCaptchaResult) => void;
  sliderVerified?: boolean;
  disabled?: boolean;
  onEnterPress?: () => void;
}

/**
 * 登录失败防线命中后展示验证码（会员端登录用）。
 * 图片由失败挑战响应一并下发；按 provider 展示算术题或滑动拼图。
 */
export function CaptchaChallengeField({
  challenge,
  value,
  onChange,
  onSliderChange,
  onSliderRelease,
  sliderVerified = false,
  disabled = false,
  onEnterPress,
}: Readonly<CaptchaChallengeFieldProps>) {
  if (challenge.provider === 'slider') {
    if (!challenge.slider) return null;
    return (
      <div style={{ marginTop: 12 }}>
        <SliderCaptcha
          key={challenge.captchaId}
          slider={challenge.slider}
          disabled={disabled}
          verified={sliderVerified}
          onChange={onSliderChange}
          onRelease={onSliderRelease}
        />
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 12 }}>
      <Input
        size="large"
        placeholder="请输入验证码"
        value={value}
        onChange={onChange}
        disabled={disabled}
        onEnterPress={onEnterPress}
        autoComplete="one-time-code"
      />
      <div
        title="验证码错误时重新提交会换新图"
        style={{
          flexShrink: 0,
          lineHeight: 0,
          border: '1px solid var(--semi-color-border)',
          borderRadius: 'var(--semi-border-radius-small)',
          overflow: 'hidden',
        }}
        dangerouslySetInnerHTML={{ __html: challenge.svg }}
      />
    </div>
  );
}

export type { SliderCaptchaResult };
