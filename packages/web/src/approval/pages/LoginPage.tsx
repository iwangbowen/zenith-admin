import { FormPasswordInput } from '@/components/PasswordInput';
import { useEffect, useRef, useState } from 'react';
import { Banner, Button, Form, Input, Toast, Typography } from '@douyinfe/semi-ui';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form/interface';
import { authContract, type LoginCaptchaChallenge, type LoginResult } from '@zenith/shared/identity';
import { api } from '@/lib/contract-query';
import { ApiError } from '@/lib/query';
import { getPreciseOs } from '@/utils/client-os';
import { usePublicCaptcha } from '@/hooks/queries/auth-public';
import SliderCaptcha, { type SliderCaptchaResult } from '@/components/captcha/SliderCaptcha';
import { approvalRequest } from '../lib/approval-request';
import { activateApprovalSession, approvalReturnTo, getApprovalAuthSnapshot } from '../lib/session';
import { useApprovalNavigate } from '../router';

export { default as ApprovalChangePassword } from '../components/ApprovalChangePassword';

export default function LoginPage({ returnTo: returnToParam }: Readonly<{ returnTo?: string }>) {
  const navigate = useApprovalNavigate();
  const returnTo = approvalReturnTo(returnToParam);
  const [submitting, setSubmitting] = useState(false);
  const formApi = useRef<FormApi | null>(null);
  const [challenge, setChallenge] = useState<Exclude<LoginResult, { token: unknown }> | null>(null);
  const [code, setCode] = useState('');
  const [sliderAnswer, setSliderAnswer] = useState<SliderCaptchaResult | null>(null);
  const [sliderToken, setSliderToken] = useState<string | null>(null);
  const [verifyingSlider, setVerifyingSlider] = useState(false);
  const captchaQuery = usePublicCaptcha({ client: approvalRequest, skipAuth: true, silent: true });
  const captchaEnabled = captchaQuery.data?.enabled ?? false;
  const initialCaptcha: LoginCaptchaChallenge | null =
    captchaEnabled && captchaQuery.data
      ? {
          captchaRequired: true,
          provider: captchaQuery.data.provider,
          captchaId: captchaQuery.data.captchaId,
          svg: captchaQuery.data.svg,
          slider: captchaQuery.data.slider,
          message: '',
        }
      : null;
  const activeCaptcha = challenge && 'captchaRequired' in challenge ? challenge : initialCaptcha;
  const captchaProvider = activeCaptcha?.provider ?? captchaQuery.data?.provider ?? 'math';

  useEffect(() => {
    setSliderAnswer(null);
    setSliderToken(null);
  }, [activeCaptcha?.captchaId]);

  const refreshCaptcha = () => {
    setSliderAnswer(null);
    setSliderToken(null);
    if (captchaEnabled) void captchaQuery.refetch();
  };

  const accept = (result: LoginResult) => {
    if ('token' in result) {
      activateApprovalSession(result.token);
      void navigate({ href: returnTo, replace: true }).catch(() => {});
    } else {
      setChallenge(result);
      setCode('');
      setSliderAnswer(null);
      setSliderToken(null);
    }
  };

  const handleSliderRelease = async (result: SliderCaptchaResult) => {
    if (!activeCaptcha || activeCaptcha.provider !== 'slider' || verifyingSlider) return;
    const captchaId = activeCaptcha.captchaId;
    setSliderToken(null);
    setVerifyingSlider(true);
    const options = { client: approvalRequest, skipAuth: true, silent: true };
    try {
      const verified = await api(
        authContract.verifyCaptcha,
        { body: { captchaId, captchaOffset: result.offset, captchaDurationMs: result.durationMs } },
        options,
      );
      if (verified.verified) {
        setSliderToken(verified.captchaToken);
        setChallenge((current) => (current && 'captchaRequired' in current ? { ...current, message: '' } : current));
        return;
      }
      setChallenge({ captchaRequired: true, ...verified.challenge, message: verified.message });
      setCode('');
      setSliderAnswer(null);
      setSliderToken(null);
    } catch (err) {
      setSliderAnswer(null);
      setSliderToken(null);
      Toast.error((err instanceof ApiError && err.message) || '验证码校验失败，请重试');
      refreshCaptcha();
    } finally {
      setVerifyingSlider(false);
    }
  };

  // 已登录（admin 同域 token 存在）时直接进列表
  useEffect(() => {
    if (getApprovalAuthSnapshot().authenticated) void navigate({ href: returnTo, replace: true }).catch(() => {});
  }, [navigate, returnTo]);

  const submit = async () => {
    if (!formApi.current || submitting || verifyingSlider) return;
    let values: { username: string; password: string };
    try {
      values = (await formApi.current.validate()) as { username: string; password: string };
    } catch {
      return;
    }
    if (activeCaptcha) {
      if (captchaProvider === 'slider' && !sliderToken && !sliderAnswer) {
        Toast.warning('请拖动滑块完成验证');
        return;
      }
      if (captchaProvider === 'math' && !code.trim()) {
        Toast.warning('请输入验证码');
        return;
      }
    }
    setSubmitting(true);
    try {
      // 精确 OS 自报（Win11 等 UA 冻结的系统）；拿不到时服务端回退 UA 解析
      const options = { client: approvalRequest, skipAuth: true, silent: true };
      if (challenge && 'mfaRequired' in challenge)
        accept(
          await api(
            authContract.mfaVerify,
            { body: { challengeId: challenge.challengeId, code, rememberDevice: false } },
            options,
          ),
        );
      else if (challenge && 'sessionConflict' in challenge)
        accept(await api(authContract.resolveSessionConflict, { body: { ticket: challenge.ticket } }, options));
      else
        accept(
          await api(
            authContract.login,
            {
              body: {
                ...values,
                os: await getPreciseOs(),
                ...(activeCaptcha
                  ? activeCaptcha.provider === 'slider'
                    ? sliderToken
                      ? { captchaId: activeCaptcha.captchaId, captchaToken: sliderToken }
                      : sliderAnswer
                        ? {
                            captchaId: activeCaptcha.captchaId,
                            captchaOffset: sliderAnswer.offset,
                            captchaDurationMs: sliderAnswer.durationMs,
                          }
                        : { captchaId: activeCaptcha.captchaId, captchaCode: code }
                    : { captchaId: activeCaptcha.captchaId, captchaCode: code }
                  : {}),
              },
            },
            options,
          ),
        );
    } catch (err) {
      if (activeCaptcha) {
        setChallenge(null);
        setCode('');
        refreshCaptcha();
      }
      Toast.error((err instanceof ApiError && err.message) || '登录失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ap-login">
      <div className="ap-login__brand">
        <Typography.Title heading={3} style={{ margin: 0 }}>
          移动审批
        </Typography.Title>
        <Typography.Text type="tertiary">Zenith Admin · 随时随地处理审批</Typography.Text>
      </div>
      <Form
        getFormApi={(api) => {
          formApi.current = api;
        }}
        onSubmit={() => void submit()}
      >
        <Form.Input
          field="username"
          noLabel
          size="large"
          placeholder="用户名/手机号"
          rules={[{ required: true, message: '请输入用户名/手机号' }]}
        />
        <FormPasswordInput
          field="password"
          noLabel
          size="large"
          placeholder="密码"
          rules={[{ required: true, message: '请输入密码' }]}
        />
        {activeCaptcha && (
          <>
            {challenge && 'captchaRequired' in challenge && challenge.message ? (
              <Banner type="warning" description={challenge.message} />
            ) : null}
            {captchaProvider === 'slider' ? (
              activeCaptcha.slider ? (
                <SliderCaptcha
                  key={activeCaptcha.captchaId}
                  slider={activeCaptcha.slider}
                  disabled={submitting || verifyingSlider}
                  verified={Boolean(sliderToken)}
                  onChange={setSliderAnswer}
                  onRelease={(result) => void handleSliderRelease(result)}
                  onRefresh={captchaEnabled ? refreshCaptcha : undefined}
                />
              ) : (
                <Typography.Text type="tertiary">验证码加载中…</Typography.Text>
              )
            ) : (
              <>
                <img
                  alt="登录验证码"
                  src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(activeCaptcha.svg)}`}
                />
                <Input value={code} onChange={setCode} placeholder="请输入图片验证码" autoComplete="one-time-code" />
              </>
            )}
          </>
        )}
        {challenge && 'mfaRequired' in challenge && (
          <>
            <Banner type="info" description={challenge.reason || '请输入多因素认证码'} />
            <Input value={code} onChange={setCode} placeholder="认证码 / 恢复码" />
          </>
        )}
        {challenge && 'sessionConflict' in challenge && (
          <Banner
            type="warning"
            description={`当前已有 ${challenge.sessions.length} 个在线会话。确认后将下线其它设备并登录。`}
          />
        )}
        <Button
          theme="solid"
          type="primary"
          size="large"
          block
          loading={submitting}
          disabled={verifyingSlider}
          style={{ marginTop: 12, height: 44 }}
          onClick={() => void submit()}
        >
          {challenge && 'sessionConflict' in challenge
            ? '下线其它设备并登录'
            : challenge && 'mfaRequired' in challenge
              ? '验证并登录'
              : '登录'}
        </Button>
      </Form>
      <Typography.Text type="tertiary" size="small" style={{ textAlign: 'center', marginTop: 16 }}>
        与后台管理系统共用账号；已在本浏览器登录后台时无需重复登录
      </Typography.Text>
    </div>
  );
}
