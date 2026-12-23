import { useCallback, useEffect, useState, type SubmitEvent } from 'react';
import { Button, Checkbox, PinCode, Spin, Typography } from '@douyinfe/semi-ui';
import { ShieldCheck } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { authContract } from '@zenith/shared/identity';
import type { MfaLoginChallenge, TotpSetupResult } from '@zenith/shared/identity';
import { api } from '@/lib/contract-query';
import { ApiError } from '@/lib/query';
import { PRIMARY_BUTTON_STYLE } from './login-styles';

const { Text } = Typography;

interface MfaLoginFormProps {
  challenge: MfaLoginChallenge;
  code: string;
  error?: string;
  loading: boolean;
  rememberDevice: boolean;
  onCodeChange: (value: string) => void;
  onRememberDeviceChange: (value: boolean) => void;
  onSubmit: () => void;
  onLeave: () => void;
}

/**
 * 登录 MFA 表单：普通挑战输入 6 位动态码；enrollmentRequired 时先展示 TOTP 绑定二维码与密钥，
 * 用户输入验证器动态码后同一提交接口完成绑定并登录。
 */
export default function MfaLoginForm({
  challenge,
  code,
  error,
  loading,
  rememberDevice,
  onCodeChange,
  onRememberDeviceChange,
  onSubmit,
  onLeave,
}: Readonly<MfaLoginFormProps>) {
  const enrollmentRequired = challenge.enrollmentRequired === true;
  const [setup, setSetup] = useState<TotpSetupResult | null>(null);
  const [setupLoading, setSetupLoading] = useState(false);
  const [setupError, setSetupError] = useState<string>();

  const loadSetup = useCallback(async (challengeId: string, cancelled?: () => boolean) => {
    setSetupLoading(true);
    setSetupError(undefined);
    try {
      const data = await api(authContract.mfaEnrollmentSetup, { body: { challengeId } }, { silent: true });
      if (!cancelled?.()) setSetup(data);
    } catch (err) {
      if (!cancelled?.()) {
        setSetupError((err instanceof ApiError && err.message) || '获取验证器密钥失败，请重试');
      }
    } finally {
      if (!cancelled?.()) setSetupLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!enrollmentRequired) return;
    let cancelled = false;
    setSetup(null);
    void loadSetup(challenge.challengeId, () => cancelled);
    return () => {
      cancelled = true;
    };
  }, [enrollmentRequired, challenge.challengeId, loadSetup]);

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };

  return (
    <form className="login-form" onSubmit={handleSubmit} noValidate>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
        <div
          style={{
            width: 36,
            height: 36,
            borderRadius: 'var(--semi-border-radius-medium)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--semi-color-primary)',
            background: 'var(--semi-color-primary-light-default)',
          }}
        >
          <ShieldCheck size={18} />
        </div>
        <div>
          <Text strong>{enrollmentRequired ? '启用双因素认证' : '需要二次验证'}</Text>
          <Text type="tertiary" size="small" style={{ display: 'block' }}>
            {enrollmentRequired
              ? '当前账号所在策略要求使用 MFA，请先绑定身份验证器后完成登录'
              : challenge.reason || '请输入身份验证器中的 6 位动态码'}
          </Text>
        </div>
      </div>

      {enrollmentRequired ? (
        <div className="login-field">
          <div className="login-field-main">
            {setupLoading ? (
              <div style={{ display: 'flex', justifyContent: 'center', padding: '12px 0' }}>
                <Spin />
              </div>
            ) : setupError ? (
              <div>
                <div className="login-field-error" role="alert">
                  {setupError}
                </div>
                <Button type="tertiary" theme="borderless" block onClick={() => void loadSetup(challenge.challengeId)}>
                  重新获取密钥
                </Button>
              </div>
            ) : setup ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
                <QRCodeSVG value={setup.otpauthUrl} size={168} />
                <Text type="tertiary" size="small" style={{ textAlign: 'center' }}>
                  使用身份验证器 App 扫码，或手动输入密钥：
                  <br />
                  <code aria-label="MFA 密钥" style={{ wordBreak: 'break-all' }}>
                    {setup.secret}
                  </code>
                </Text>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="login-field">
        <div className="login-field-main">
          <PinCode
            count={6}
            size="large"
            value={code}
            autoFocus={!enrollmentRequired || !!setup}
            onChange={(value) => onCodeChange(value)}
          />
          {error ? (
            <div className="login-field-error" role="alert">
              {error}
            </div>
          ) : null}
        </div>
      </div>
      <div className="login-field">
        <Checkbox checked={rememberDevice} onChange={(e) => onRememberDeviceChange(Boolean(e.target.checked))}>
          记住此设备，下次免二次验证
        </Checkbox>
      </div>
      <Button
        htmlType="submit"
        type="primary"
        theme="solid"
        loading={loading}
        disabled={enrollmentRequired && !setup}
        block
        size="large"
        style={PRIMARY_BUTTON_STYLE}
      >
        {enrollmentRequired ? '绑定并登录' : '验证并登录'}
      </Button>
      <Button type="tertiary" theme="borderless" block style={{ marginTop: 8 }} onClick={onLeave}>
        返回账号密码登录
      </Button>
    </form>
  );
}
