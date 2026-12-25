import { Divider, Select } from '@douyinfe/semi-ui';
import { Building2 } from 'lucide-react';
import type { TenantOption } from '@zenith/shared/identity';

// 平台视角租户切换（仅平台管理员且有可用租户时由父级条件渲染）
export function TenantSwitcher({
  tenantList,
  viewingTenantId,
  handleSwitchTenant,
}: Readonly<{
  tenantList: TenantOption[];
  viewingTenantId: number | null;
  handleSwitchTenant: (tenantId: number | null) => Promise<void>;
}>) {
  return (
    <>
      <Select
        className="admin-tenant-switcher"
        prefix={<Building2 size={14} />}
        placeholder="平台视角"
        value={viewingTenantId ?? undefined}
        onChange={(v) => handleSwitchTenant((v as number) ?? null)}
        showClear
        onClear={() => handleSwitchTenant(null)}
        optionList={tenantList.map((t) => ({ value: t.id, label: t.name }))}
        size="small"
      />
      <Divider
        className="admin-tenant-switcher__divider"
        layout="vertical"
        margin="4px"
        style={{ height: 16, borderLeftColor: 'var(--color-border)' }}
      />
    </>
  );
}
