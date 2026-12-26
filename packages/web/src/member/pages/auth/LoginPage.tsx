import { PasswordInput } from '@/components/PasswordInput';
import { useState } from 'react';
import { Input, Button, PinCode, Toast } from '@douyinfe/semi-ui';
import { Crown } from 'lucide-react';
import type { LoginCaptchaChallenge } from '@zenith/shared/identity';
import { useMemberAuth } from '../../hooks/useMemberAuth';
import { useSmsCode } from '../../hooks/useSmsCode';
import { CaptchaChallengeField, type SliderCaptchaResult } from '../../components/CaptchaChallengeField';
import { useMemberNavigate } from '../../router';

const PHONE_REGEX = /^1[3-9]\d{9}$/;

export default function LoginPage() {
  const navigate = useMemberNavigate();
  const { login, verifyCaptcha } = useMemberAuth();
  const { counting, send } = useSmsCode('login');
  const [tab, setTab] = useState<'password' | 'sms'>('password');
  const [loading, setLoading] = useState(false);
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [smsCode, setSmsCode] = useState('');
  // 登录失败防护命中后服务端下发的验证码挑战（不锁定账号，答对即可继续登录）
  const [captcha, setCaptcha] = useState<LoginCaptchaChallenge | null>(null);
  const [captchaCode, setCaptchaCode] = useState('');
  const [sliderAnswer, setSliderAnswer] = useState<SliderCaptchaResult | null>(null);
  const [sliderToken, setSliderToken] = useState<string | null>(null);
  const [verifyingSlider, setVerifyingSlider] = useState(false);

  const handleSliderRelease = async (result: SliderCaptchaResult) => {
    if (!captcha || captcha.provider !== 'slider' || verifyingSlider) return;
    const captchaId = captcha.captchaId;
    setSliderToken(null);
    setVerifyingSlider(true);
    try {
      const verified = await verifyCaptcha({
        captchaId,
        captchaOffset: result.offset,
        captchaDurationMs: result.durationMs,
      });
      if (verified.verified) {
        setSliderToken(verified.captchaToken);
        return;
      }
      setCaptcha({ captchaRequired: true, ...verified.challenge, message: verified.message });
      setCaptchaCode('');
      setSliderAnswer(null);
      setSliderToken(null);
      Toast.warning(verified.message);
    } catch {
      setSliderAnswer(null);
      setSliderToken(null);
      Toast.error('验证码校验失败，请重试');
    } finally {
      setVerifyingSlider(false);
    }
  };

  const handleLogin = async () => {
    if (verifyingSlider) return;
    if (tab === 'password') {
      if (!account || !password) {
        Toast.warning('请输入账号和密码');
        return;
      }
      if (captcha?.provider === 'slider' && !sliderToken && !sliderAnswer) {
        Toast.warning('请拖动滑块完成验证');
        return;
      }
      if (captcha?.provider === 'math' && !captchaCode.trim()) {
        Toast.warning('请输入验证码');
        return;
      }
    } else if (!PHONE_REGEX.test(phone) || smsCode.length !== 6) {
      Toast.warning('请输入手机号和 6 位验证码');
      return;
    }
    setLoading(true);
    const res = await login(
      tab === 'password'
        ? {
            loginType: 'password',
            account,
            password,
            ...(captcha
              ? captcha.provider === 'slider'
                ? sliderToken
                  ? { captchaId: captcha.captchaId, captchaToken: sliderToken }
                  : sliderAnswer
                    ? {
                        captchaId: captcha.captchaId,
                        captchaOffset: sliderAnswer.offset,
                        captchaDurationMs: sliderAnswer.durationMs,
                      }
                    : { captchaId: captcha.captchaId, captchaCode }
                : { captchaId: captcha.captchaId, captchaCode }
              : {}),
          }
        : { loginType: 'sms', phone, smsCode },
    );
    setLoading(false);
    if (res.code === 0) {
      if ('captchaRequired' in res.data) {
        setCaptcha(res.data);
        setCaptchaCode('');
        setSliderAnswer(null);
        setSliderToken(null);
        Toast.warning(res.data.message);
        return;
      }
      Toast.success('登录成功');
      navigate('/home', { replace: true });
    } else {
      if (captcha) {
        setCaptcha(null);
        setCaptchaCode('');
        setSliderAnswer(null);
        setSliderToken(null);
      }
      Toast.error(res.message || '登录失败');
    }
  };

  return (
    <div className="mc-auth-wrap">
      <div className="mc-auth-card">
        <div className="mc-auth-logo">
          <Crown size={28} />
        </div>
        <div className="mc-auth-title">会员登录</div>
        <div className="mc-auth-sub">欢迎回来，登录你的会员账户</div>

        <div className="mc-auth-tabs">
          <button
            type="button"
            className={`mc-auth-tab${tab === 'password' ? ' active' : ''}`}
            onClick={() => setTab('password')}
          >
            密码登录
          </button>
          <button
            type="button"
            className={`mc-auth-tab${tab === 'sms' ? ' active' : ''}`}
            onClick={() => setTab('sms')}
          >
            验证码登录
          </button>
        </div>

        {tab === 'password' ? (
          <>
            <Input
              size="large"
              placeholder="手机号 / 邮箱 / 用户名"
              value={account}
              onChange={setAccount}
              style={{ marginBottom: 12 }}
            />
            <PasswordInput
              size="large"
              placeholder="登录密码"
              value={password}
              onChange={setPassword}
              onEnterPress={handleLogin}
            />
            {captcha && (
              <CaptchaChallengeField
                challenge={captcha}
                value={captchaCode}
                onChange={setCaptchaCode}
                onSliderChange={setSliderAnswer}
                onSliderRelease={(result) => void handleSliderRelease(result)}
                sliderVerified={Boolean(sliderToken)}
                disabled={loading || verifyingSlider}
                onEnterPress={handleLogin}
              />
            )}
          </>
        ) : (
          <>
            <Input size="large" placeholder="手机号" value={phone} onChange={setPhone} style={{ marginBottom: 12 }} />
            <div
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleLogin();
              }}
            >
              <PinCode count={6} value={smsCode} onChange={setSmsCode} />
              <div style={{ textAlign: 'right', marginTop: 8 }}>
                <Button theme="borderless" size="small" disabled={counting > 0} onClick={() => send(phone)}>
                  {counting > 0 ? `${counting}s` : '获取验证码'}
                </Button>
              </div>
            </div>
          </>
        )}

        <div style={{ textAlign: 'right', margin: '10px 0 20px' }}>
          <button type="button" className="mc-auth-link" onClick={() => navigate('/forgot-password')}>
            忘记密码？
          </button>
        </div>

        <Button
          size="large"
          theme="solid"
          block
          loading={loading}
          onClick={handleLogin}
          style={{ background: 'var(--m-primary)' }}
        >
          登录
        </Button>

        <div className="mc-auth-footer">
          还没有账户？
          <button type="button" className="mc-auth-link" onClick={() => navigate('/register')}>
            立即注册
          </button>
        </div>
      </div>
    </div>
  );
}
