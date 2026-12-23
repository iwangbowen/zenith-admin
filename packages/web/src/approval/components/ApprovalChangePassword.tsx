import { useRef, useState } from 'react';
import { Button, Form, Toast } from '@douyinfe/semi-ui';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form/interface';
import { authContract } from '@zenith/shared/identity';
import { api } from '@/lib/contract-query';
import { approvalRequest } from '../lib/approval-request';
import { clearApprovalSession } from '../lib/session';

export default function ApprovalChangePassword() {
  const form = useRef<FormApi | null>(null);
  const [saving, setSaving] = useState(false);
  const changePassword = async () => {
    if (!form.current) return;
    try {
      const { oldPassword, newPassword, confirm } = (await form.current.validate()) as {
        oldPassword: string;
        newPassword: string;
        confirm: string;
      };
      if (newPassword !== confirm) {
        Toast.warning('两次输入的新密码不一致');
        return;
      }
      setSaving(true);
      await api(authContract.changePassword, { body: { oldPassword, newPassword } }, { client: approvalRequest });
      Toast.success('密码已修改，请重新登录');
      clearApprovalSession();
    } catch {
      /* validation and API own errors */
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ap-login">
      <h2>请修改登录密码</h2>
      <Form
        getFormApi={(formApi) => {
          form.current = formApi;
        }}
      >
        <Form.Input field="oldPassword" mode="password" label="原密码" rules={[{ required: true }]} />
        <Form.Input field="newPassword" mode="password" label="新密码" rules={[{ required: true }, { min: 6 }]} />
        <Form.Input field="confirm" mode="password" label="确认新密码" rules={[{ required: true }]} />
      </Form>
      <Button block theme="solid" loading={saving} onClick={() => void changePassword()}>
        修改密码
      </Button>
      <Button block onClick={clearApprovalSession}>
        退出登录
      </Button>
    </div>
  );
}
