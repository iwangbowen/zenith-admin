import { useEffect, useState } from 'react';
import { authContract, type LoginCaptchaChallenge } from '@zenith/shared/identity';
import { api } from '@/lib/contract-query';
import { ApiError } from '@/lib/query';
import type { SliderCaptchaResult } from '@/components/captcha/SliderCaptcha';

/** 登录页滑块挑战状态：松手校验、一次性凭证与失败换图 */
export function useLoginSliderCaptcha(
  captcha: LoginCaptchaChallenge | null,
  onChallenge: (challenge: LoginCaptchaChallenge) => void,
  onError: (message: string | null) => void,
  onRefreshFallback: () => void,
) {
  const [answer, setAnswer] = useState<SliderCaptchaResult | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const captchaId = captcha?.captchaId;

  useEffect(() => {
    setAnswer(null);
    setToken(null);
  }, [captchaId]);

  const reset = () => {
    setAnswer(null);
    setToken(null);
  };

  const release = async (result: SliderCaptchaResult) => {
    if (!captcha || captcha.provider !== 'slider' || verifying) return;
    const id = captcha.captchaId;
    setToken(null);
    setVerifying(true);
    try {
      const verified = await api(
        authContract.verifyCaptcha,
        { body: { captchaId: id, captchaOffset: result.offset, captchaDurationMs: result.durationMs } },
        { silent: true },
      );
      if (verified.verified) {
        setToken(verified.captchaToken);
        onError(null);
        return;
      }
      onChallenge({ captchaRequired: true, ...verified.challenge, message: verified.message });
      reset();
      onError(verified.message);
    } catch (err) {
      reset();
      onError(err instanceof ApiError ? err.message : '验证码校验失败，请重试');
      onRefreshFallback();
    } finally {
      setVerifying(false);
    }
  };

  return { answer, setAnswer, token, verifying, reset, release };
}
