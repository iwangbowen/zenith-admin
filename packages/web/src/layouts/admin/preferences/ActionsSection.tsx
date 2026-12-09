import { Button, Dropdown, SplitButtonGroup } from '@douyinfe/semi-ui';
import { ChevronDown, ClipboardPaste, Copy, Download } from 'lucide-react';
import { confirmDanger } from '@/utils/confirm';

// ── 复制 / 导入 / 导出 / 重置 ──
export function PrefsActionsSection({
  handleCopyPreferences,
  onOpenImport,
  onExportPreferences,
  resetPreferences,
}: Readonly<{
  handleCopyPreferences: () => void;
  onOpenImport: () => void;
  onExportPreferences: () => void;
  resetPreferences: () => void;
}>) {
  return (
    <div className="prefs-reset-btn" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <SplitButtonGroup style={{ display: 'flex' }}>
        <Button
          theme="light"
          icon={<Copy size={14} />}
          onClick={handleCopyPreferences}
          style={{ flex: 1 }}
        >
          复制偏好
        </Button>
        <Dropdown
          trigger="click"
          position="bottomRight"
          clickToHide
          render={(
            <Dropdown.Menu>
              <Dropdown.Item icon={<ClipboardPaste size={14} />} onClick={onOpenImport}>
                导入偏好
              </Dropdown.Item>
              <Dropdown.Item icon={<Download size={14} />} onClick={onExportPreferences}>
                导出配置文件
              </Dropdown.Item>
            </Dropdown.Menu>
          )}
        >
          <Button theme="light" icon={<ChevronDown size={14} />} aria-label="更多偏好操作" />
        </Dropdown>
      </SplitButtonGroup>
      <Button
        type="danger"
        theme="light"
        block
        onClick={() => {
          confirmDanger({
            title: '恢复系统默认',
            content: '清除个人偏好覆盖，重新跟随系统当前默认值。确定恢复吗？',
            okText: '重置',
            cancelText: '取消',
            onOk: () => {
              resetPreferences();
            },
          });
        }}
      >
        恢复系统默认
      </Button>
    </div>
  );
}
