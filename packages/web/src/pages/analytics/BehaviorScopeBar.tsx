/** 行为分析全局范围筛选：站点 / 应用 / 环境，一次切换作用于所有支持范围参数的分析 Tab。 */
import { useMemo } from 'react';
import { Button, Space, Typography } from '@douyinfe/semi-ui';
import { RotateCcw } from 'lucide-react';
import { FilterSelect } from '@/components/search-filters';
import { ANALYTICS_ENVIRONMENT_OPTIONS } from '@zenith/shared/analytics';
import type { AnalyticsEnvironment } from '@zenith/shared/analytics';
import { useAnalyticsScopeOptions } from '@/hooks/queries/analytics';
import { useBehaviorScope } from './behavior-scope-context';

export function BehaviorScopeBar() {
  const { siteId, appId, environment, setScope } = useBehaviorScope();
  const optionsQuery = useAnalyticsScopeOptions();
  const siteOptions = useMemo(
    () => (optionsQuery.data?.sites ?? []).map((site) => ({ value: site.id, label: site.name })),
    [optionsQuery.data?.sites],
  );
  const appOptions = useMemo(
    () => (optionsQuery.data?.appIds ?? []).map((value) => ({ value, label: value })),
    [optionsQuery.data?.appIds],
  );

  return (
    <div className="search-area" style={{ marginBottom: 4 }}>
      <div className="responsive-toolbar">
        <Space wrap>
          <Typography.Text type="tertiary" size="small">
            分析范围
          </Typography.Text>
          <FilterSelect
            items={siteOptions}
            value={siteId}
            onChange={(value) => setScope({ siteId: value as number | undefined, appId, environment })}
            placeholder="全部站点"
            width={180}
          />
          <FilterSelect
            items={appOptions}
            value={appId}
            onChange={(value) => setScope({ siteId, appId: value as string | undefined, environment })}
            placeholder="全部应用"
            width={150}
          />
          <FilterSelect
            items={ANALYTICS_ENVIRONMENT_OPTIONS}
            value={environment}
            onChange={(value) => setScope({ siteId, appId, environment: value as AnalyticsEnvironment | undefined })}
            placeholder="全部环境"
            width={130}
          />
          {(siteId != null || appId || environment) && (
            <Button icon={<RotateCcw size={14} />} theme="borderless" onClick={() => setScope({})}>
              重置
            </Button>
          )}
        </Space>
      </div>
    </div>
  );
}
