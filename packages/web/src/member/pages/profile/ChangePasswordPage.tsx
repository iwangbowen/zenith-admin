import { PasswordInput } from '@/components/PasswordInput';
import { useState } from 'react';
import { Button, Toast, Card } from '@douyinfe/semi-ui';
import { useMemberAuth } from '../../hooks/useMemberAuth';
import { MemberPage } from '../../components/MemberPage';
import { FieldRow } from '../../components/FieldRow';
import { useChangeMemberPassword } from '../../hooks/queries';
import { useMemberRouterInstance } from '../../router';

export default function ChangePasswordPage() {
  const router = useMemberRouterInstance();
  const { member } = useMemberAuth();
  const needOld = member?.hasPassword ?? true;
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const changePasswordMutation = useChangeMemberPassword();

  const handleSave = async () => {
    if (needOld && !oldPassword) {
      Toast.warning('请输入原密码');
      return;
    }
    if (newPassword.length < 6) {
      Toast.warning('新密码至少 6 位');
      return;
    }
    if (newPassword !== confirm) {
      Toast.warning('两次输入的密码不一致');
      return;
    }
    try {
      await changePasswordMutation.mutateAsync({
        body: {
          oldPassword: needOld ? oldPassword : undefined,
          newPassword,
        },
      });
      Toast.success('密码已修改');
      router.history.back();
    } catch {
      // memberRequest 已展示服务端错误，页面只需收住 rejected promise。
    }
  };

  return (
    <MemberPage title={needOld ? '修改密码' : '设置密码'} showBack noTabbar>
      <Card style={{ maxWidth: 520, marginBottom: 16, marginLeft: 'auto', marginRight: 'auto' }}>
        {needOld && (
          <FieldRow label="原密码">
            <PasswordInput value={oldPassword} onChange={setOldPassword} placeholder="请输入原密码" borderless />
          </FieldRow>
        )}
        <FieldRow label="新密码">
          <PasswordInput value={newPassword} onChange={setNewPassword} placeholder="至少 6 位" borderless />
        </FieldRow>
        <FieldRow label="确认密码">
          <PasswordInput value={confirm} onChange={setConfirm} placeholder="再次输入新密码" borderless />
        </FieldRow>
      </Card>
      <div style={{ maxWidth: 520, margin: '0 auto' }}>
        <Button
          theme="solid"
          loading={changePasswordMutation.isPending}
          onClick={handleSave}
          style={{ background: 'var(--m-primary)' }}
        >
          确认修改
        </Button>
      </div>
    </MemberPage>
  );
}
