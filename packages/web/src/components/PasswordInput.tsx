import { useState, type ComponentProps } from 'react';
import { Input, withField } from '@douyinfe/semi-ui';
import { useKeyLockState } from '@tanstack/react-hotkeys';

/**
 * 统一密码输入：默认掩码，使用 Semi 自带的明文切换按钮。
 * 累计密码 / 秘钥字段都走这里，避免各页重复实现显隐状态。
 */
export type PasswordInputProps = Omit<ComponentProps<typeof Input>, 'mode' | 'type'>;

export function PasswordInput({ onFocus, onBlur, ...props }: PasswordInputProps) {
  const capsLock = useKeyLockState('CapsLock');
  const [focused, setFocused] = useState(false);
  return (
    <>
      <Input
        {...props}
        mode="password"
        onFocus={(event) => {
          setFocused(true);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          onBlur?.(event);
        }}
      />
      {focused && capsLock ? (
        <div role="status" style={{ marginTop: 4, fontSize: 12, lineHeight: 1.4, color: 'var(--semi-color-warning)' }}>
          大写锁定（Caps Lock）已开启
        </div>
      ) : null}
    </>
  );
}

/** Form 中使用的密码字段（保留 field / rules / label 等表单能力） */
export const FormPasswordInput = withField(PasswordInput, { maintainCursor: true });
