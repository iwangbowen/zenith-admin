import { useCallback, useState } from 'react';

/** 锁屏密码设置弹窗状态与打开入口（自 AdminLayout 原样搬移）。 */
export function useLockPasswordModal() {
  const [lockPasswordModalVisible, setLockPasswordModalVisible] = useState(false);
  const [lockPasswordModalMode, setLockPasswordModalMode] = useState<'set' | 'change'>('set');
  const [newLockPassword, setNewLockPassword] = useState('');
  const [confirmLockPassword, setConfirmLockPassword] = useState('');
  const handleOpenLockPasswordModal = useCallback((m: 'set' | 'change') => {
    setLockPasswordModalMode(m);
    setNewLockPassword('');
    setConfirmLockPassword('');
    setLockPasswordModalVisible(true);
  }, []);
  return {
    lockPasswordModalVisible,
    setLockPasswordModalVisible,
    lockPasswordModalMode,
    setLockPasswordModalMode,
    newLockPassword,
    setNewLockPassword,
    confirmLockPassword,
    setConfirmLockPassword,
    handleOpenLockPasswordModal,
  };
}
