import { Button, Space } from '@douyinfe/semi-ui';
import { LayoutGrid, List as ListIcon } from 'lucide-react';

export type FileViewMode = 'list' | 'grid';

interface FileViewModeToggleProps {
  readonly value: FileViewMode;
  readonly onChange: (mode: FileViewMode) => void;
  readonly disabled?: boolean;
}

/** 文件浏览视图切换：列表 / 网格双按钮（文件列表、网盘、文件管理器、存储浏览共用） */
export function FileViewModeToggle({ value, onChange, disabled }: FileViewModeToggleProps) {
  return (
    <Space spacing={0}>
      <Button
        size="small"
        theme={value === 'list' ? 'solid' : 'light'}
        type={value === 'list' ? 'primary' : 'tertiary'}
        icon={<ListIcon size={14} />}
        disabled={disabled}
        aria-label="列表视图"
        title="列表视图"
        style={{ borderRadius: '4px 0 0 4px' }}
        onClick={() => onChange('list')}
      />
      <Button
        size="small"
        theme={value === 'grid' ? 'solid' : 'light'}
        type={value === 'grid' ? 'primary' : 'tertiary'}
        icon={<LayoutGrid size={14} />}
        disabled={disabled}
        aria-label="网格视图"
        title="网格视图"
        style={{ borderRadius: '0 4px 4px 0' }}
        onClick={() => onChange('grid')}
      />
    </Space>
  );
}
