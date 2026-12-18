import { useState, type ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Dropdown, Popover, Tooltip } from '@douyinfe/semi-ui';
import { describe, expect, it, vi } from 'vitest';
import { preferencePolicySchema, type HeaderDropdownTrigger } from '@zenith/shared/preferences';
import { PreferencesContext, defaultPreferences, type PreferencesContextValue } from './usePreferences';
import { useHeaderPopupTrigger } from './useHeaderPopupTrigger';

function makePreferencesContext(headerDropdownTrigger: HeaderDropdownTrigger): PreferencesContextValue {
  const policy = preferencePolicySchema.parse({});
  return {
    preferences: { ...defaultPreferences, headerDropdownTrigger },
    overrides: {},
    policy,
    customHotkeys: {},
    setCustomHotkeys: () => {},
    canEditHotkeys: true,
    setPreferences: () => ({ applied: 0, skipped: 0 }),
    resetPreferences: () => {},
    resetPreference: () => {},
    canEditPreference: () => true,
    canOverridePreference: () => true,
    isPreferenceOverridden: () => false,
    hasEditablePreferences: true,
    hasManagedPreferences: false,
    ready: true,
  };
}

function Wrapper({ mode, children }: Readonly<{ mode: HeaderDropdownTrigger; children: ReactNode }>) {
  return (
    <PreferencesContext.Provider value={makePreferencesContext(mode)}>
      {children}
    </PreferencesContext.Provider>
  );
}

function DropdownHarness({ onOpen }: Readonly<{ onOpen?: () => void }>) {
  const [visible, setVisible] = useState(false);
  const { popupKey, popupProps, triggerProps, tooltipEnabled } = useHeaderPopupTrigger({ visible, setVisible, onOpen });
  return (
    <div>
      <button type="button">外部区域</button>
      <Dropdown
        key={popupKey}
        {...popupProps}
        motion={false}
        clickToHide
        render={
          <Dropdown.Menu>
            <Dropdown.Item>深色</Dropdown.Item>
          </Dropdown.Menu>
        }
      >
        <span style={{ display: 'inline-flex' }} tabIndex={-1} {...triggerProps}>
          <Tooltip content="切换主题提示" position="bottom" motion={false} mouseEnterDelay={0} mouseLeaveDelay={0} clickTriggerToHide condition={tooltipEnabled}>
            <button type="button" aria-label="切换主题">切换主题</button>
          </Tooltip>
        </span>
      </Dropdown>
    </div>
  );
}

function PopoverHarness({ onOpen }: Readonly<{ onOpen?: () => void }>) {
  const [visible, setVisible] = useState(false);
  const { popupKey, popupProps, triggerProps } = useHeaderPopupTrigger({
    visible,
    setVisible,
    onOpen,
    hoverDelays: { enter: 0, leave: 0 },
  });
  return (
    <div>
      <button type="button">外部区域</button>
      <Popover
        key={popupKey}
        {...popupProps}
        motion={false}
        content={<div>弹层内容</div>}
      >
        <div {...triggerProps}>
          <button type="button">我的任务</button>
        </div>
      </Popover>
    </div>
  );
}

describe('useHeaderPopupTrigger', () => {
  it('默认点击模式支持首次点击展开、再次点击收起，以及点击菜单项后同步收起', async () => {
    const onOpen = vi.fn();
    render(
      <Wrapper mode="click">
        <DropdownHarness onOpen={onOpen} />
      </Wrapper>,
    );

    const trigger = screen.getByRole('button', { name: '切换主题' });

    // 悬停显示 Tooltip，但不会展开 Dropdown
    fireEvent.mouseEnter(trigger);
    await waitFor(() => expect(screen.getByText('切换主题提示')).toBeTruthy());
    expect(screen.queryByText('深色')).toBeNull();
    expect(onOpen).not.toHaveBeenCalled();

    // 第一次点击展开 Dropdown，同时收起 Tooltip
    fireEvent.mouseDown(trigger);
    fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByText('深色')).toBeTruthy());
    await waitFor(() => expect(screen.queryByText('切换主题提示')).toBeNull());
    expect(onOpen).toHaveBeenCalledTimes(1);

    // 展开态再次悬停按钮也不会弹出 Tooltip
    fireEvent.mouseEnter(trigger);
    expect(screen.queryByText('切换主题提示')).toBeNull();

    // 再次点击触发按钮收起
    fireEvent.mouseDown(trigger);
    fireEvent.click(trigger);
    await waitFor(() => expect(screen.queryByText('深色')).toBeNull());
    expect(onOpen).toHaveBeenCalledTimes(1);

    // 重新点击展开，再点击菜单项后通过 clickToHide 收起且状态同步
    fireEvent.click(trigger);
    const item = await screen.findByText('深色');
    fireEvent.click(item);
    await waitFor(() => expect(screen.queryByText('深色')).toBeNull());

    // 菜单项收起后，单次点击即可再次展开
    fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByText('深色')).toBeTruthy());
    expect(onOpen).toHaveBeenCalledTimes(3);
  });

  it('点击模式下 Popover 支持再次点击收起、点击外部收起，且切换为悬浮模式立即生效', async () => {
    const onOpen = vi.fn();
    const { rerender } = render(
      <Wrapper mode="click">
        <PopoverHarness onOpen={onOpen} />
      </Wrapper>,
    );

    const trigger = screen.getByRole('button', { name: '我的任务' });
    const outside = screen.getByRole('button', { name: '外部区域' });

    fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByText('弹层内容')).toBeTruthy());
    expect(onOpen).toHaveBeenCalledTimes(1);

    // 点击外部收起
    fireEvent.mouseDown(outside);
    await waitFor(() => expect(screen.queryByText('弹层内容')).toBeNull());

    // 再次点击展开并二次点击收起
    fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByText('弹层内容')).toBeTruthy());
    fireEvent.mouseDown(trigger);
    fireEvent.click(trigger);
    await waitFor(() => expect(screen.queryByText('弹层内容')).toBeNull());

    // 运行时切到 hover 模式：触发实例重挂，悬停展开
    rerender(
      <Wrapper mode="hover">
        <PopoverHarness onOpen={onOpen} />
      </Wrapper>,
    );
    const hoverTrigger = screen.getByRole('button', { name: '我的任务' }).parentElement!;
    await act(async () => {
      fireEvent.mouseEnter(hoverTrigger);
    });
    await waitFor(() => expect(screen.getByText('弹层内容')).toBeTruthy());
  });
});
