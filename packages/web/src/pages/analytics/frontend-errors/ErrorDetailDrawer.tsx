import type { Dispatch, SetStateAction } from 'react';
import {
  Button,
  Card,
  Collapse,
  Descriptions,
  Empty,
  Form,
  Select,
  SideSheet,
  Space,
  Switch,
  Tag,
  TextArea,
  Typography,
} from '@douyinfe/semi-ui';
import { JsonBlock } from '@/components/JsonBlock';
import PageLoading from '@/components/PageLoading';
import {
  CodeBlock as TextBlock,
  ErrorLevelTag as LevelTag,
  ErrorStatusTag as StatusTag,
  ErrorTypeTag as TypeTag,
} from '@/components/error-tracking';
import { LineChart, chartOptions, makeLineSpec } from '@/components/charts';
import { formatDateTime } from '@/utils/date';
import { EMPTY_PLACEHOLDER } from '@/utils/table-columns';
import type { ErrorLevel, ErrorStatus } from '@zenith/shared/analytics';
import { ERROR_LEVEL_OPTIONS, ERROR_STATUS_OPTIONS } from '@zenith/shared/analytics';
import type { useFrontendErrorGroupDetail } from '@/hooks/queries/analytics';
import type { toUserOptions } from '@/hooks/queries/users';
import { BreadcrumbTimeline, ReplayJumpButton, SmallDistribution, TraceJumpButton, toNumberOrNull } from './shared';

const { Text, Title } = Typography;

type FrontendErrorGroupDetailData = NonNullable<ReturnType<typeof useFrontendErrorGroupDetail>['data']>;

export interface GroupHandleForm {
  status: ErrorStatus;
  level: ErrorLevel;
  assigneeId: number | null;
  note: string;
}

interface ErrorDetailDrawerProps {
  visible: boolean;
  onClose: () => void;
  detail: FrontendErrorGroupDetailData | null;
  loading: boolean;
  failed: boolean;
  showSymbolicated: boolean;
  onShowSymbolicatedChange: (value: boolean) => void;
  activeStack: string;
  trendSpec: ReturnType<typeof makeLineSpec>;
  canManage: boolean;
  groupForm: GroupHandleForm;
  onGroupFormChange: Dispatch<SetStateAction<GroupHandleForm>>;
  adminOptions: ReturnType<typeof toUserOptions>;
  saving: boolean;
  onSave: () => void;
}

/** 错误详情抽屉（原 FrontendErrorsPage 内嵌 SideSheet）。 */
export function ErrorDetailDrawer({
  visible,
  onClose,
  detail,
  loading,
  failed,
  showSymbolicated,
  onShowSymbolicatedChange,
  activeStack,
  trendSpec,
  canManage,
  groupForm,
  onGroupFormChange: setGroupForm,
  adminOptions,
  saving,
  onSave,
}: Readonly<ErrorDetailDrawerProps>) {
  return (
    <SideSheet
      title={detail ? `Issue #${detail.group.id}` : '错误详情'}
      visible={visible}
      onCancel={onClose}
      width={720}
      className="zx-flat-panels"
    >
      {detail && !loading ? (
        <Space vertical align="start" style={{ width: '100%' }}>
          <Space wrap>
            <TypeTag type={detail.group.errorType} />
            <LevelTag level={detail.group.level} />
            <StatusTag status={detail.group.status} />
            <Tag color="red">触发 {detail.group.count}</Tag>
            <Tag color="blue">影响用户 {detail.group.affectedUsers}</Tag>
          </Space>

          <Card title="错误信息" style={{ width: '100%' }}>
            <TextBlock maxHeight={160}>{detail.group.message}</TextBlock>
          </Card>

          <Card
            title="堆栈"
            style={{ width: '100%' }}
            headerExtraContent={
              detail.symbolicatedStack ? (
                <Space spacing={8}>
                  <Text size="small" type="tertiary">
                    {showSymbolicated ? '源码还原' : '原始堆栈'}
                  </Text>
                  <Switch size="small" checked={showSymbolicated} onChange={onShowSymbolicatedChange} />
                </Space>
              ) : null
            }
          >
            <TextBlock>{activeStack}</TextBlock>
          </Card>

          <Card title="发生趋势" style={{ width: '100%' }}>
            <div style={{ height: 180 }}>
              <LineChart {...trendSpec} options={chartOptions} height={180} />
            </div>
          </Card>

          <div
            className="auto-grid"
            style={{ ['--auto-grid-min' as string]: '260px', ['--auto-grid-cols' as string]: 2, width: '100%' }}
          >
            <Card title="浏览器分布">
              <SmallDistribution data={detail.browsers} />
            </Card>
            <Card title="系统分布">
              <SmallDistribution data={detail.os} />
            </Card>
          </div>

          <Card title="处理" style={{ width: '100%' }}>
            <Form labelPosition="left" labelWidth={90}>
              <Form.Slot label="状态">
                <Select
                  disabled={!canManage}
                  value={groupForm.status}
                  optionList={ERROR_STATUS_OPTIONS}
                  style={{ width: '100%' }}
                  onChange={(value) => setGroupForm((prev) => ({ ...prev, status: value as ErrorStatus }))}
                />
              </Form.Slot>
              <Form.Slot label="级别">
                <Select
                  disabled={!canManage}
                  value={groupForm.level}
                  optionList={ERROR_LEVEL_OPTIONS}
                  style={{ width: '100%' }}
                  onChange={(value) => setGroupForm((prev) => ({ ...prev, level: value as ErrorLevel }))}
                />
              </Form.Slot>
              <Form.Slot label="指派">
                <Select
                  disabled={!canManage}
                  showClear
                  filter
                  placeholder="未指派"
                  value={groupForm.assigneeId ?? undefined}
                  optionList={adminOptions}
                  style={{ width: '100%' }}
                  onChange={(value) => setGroupForm((prev) => ({ ...prev, assigneeId: toNumberOrNull(value) }))}
                />
              </Form.Slot>
              <Form.Slot label="备注">
                <TextArea
                  disabled={!canManage}
                  autosize={{ minRows: 3, maxRows: 6 }}
                  maxLength={2000}
                  value={groupForm.note}
                  onChange={(value) => setGroupForm((prev) => ({ ...prev, note: value }))}
                />
              </Form.Slot>
              {canManage && (
                <Button type="primary" loading={saving} onClick={onSave}>
                  保存
                </Button>
              )}
            </Form>
          </Card>

          <Card title="最近事件" style={{ width: '100%' }}>
            {detail.recentEvents.length > 0 ? (
              <Collapse accordion>
                {detail.recentEvents.map((event) => (
                  <Collapse.Panel
                    key={event.id}
                    itemKey={String(event.id)}
                    header={`${formatDateTime(event.createdAt)} · ${event.browser || '未知浏览器'} · ${event.pageUrl || '未知页面'}`}
                  >
                    <Descriptions
                      align="plain"
                      data={[
                        { key: '时间', value: formatDateTime(event.createdAt) },
                        { key: '浏览器', value: `${event.browser || '未知'} ${event.browserVersion || ''}` },
                        { key: '系统/设备', value: `${event.os || '未知'} / ${event.deviceType || 'unknown'}` },
                        { key: '页面', value: event.pageUrl || EMPTY_PLACEHOLDER },
                        { key: '会话', value: event.sessionId || EMPTY_PLACEHOLDER },
                      ]}
                    />
                    <Title heading={6} style={{ margin: '12px 0 8px' }}>
                      Context <TraceJumpButton event={event} />
                      <ReplayJumpButton replayId={event.replayId} />
                    </Title>
                    <JsonBlock maxHeight={180} value={event.context} />
                    <Title heading={6} style={{ margin: '12px 0 8px' }}>
                      Breadcrumbs
                    </Title>
                    <BreadcrumbTimeline breadcrumbs={event.breadcrumbs} />
                  </Collapse.Panel>
                ))}
              </Collapse>
            ) : (
              <Empty title="暂无最近事件" />
            )}
          </Card>
        </Space>
      ) : failed ? (
        <Empty title="错误详情不存在或无权查看" />
      ) : (
        <PageLoading inline />
      )}
    </SideSheet>
  );
}
