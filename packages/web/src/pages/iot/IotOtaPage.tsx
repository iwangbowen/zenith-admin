import { EntityContextView } from '@/components/entity-relations/EntityRelationButton';
import EntityRefBadge from '@/components/entity-relations/EntityRefBadge';
import { useListDeepLink } from '@/hooks/useListDeepLink';
import { parseIotDetailId } from './iot-form-utils';
import { useIotOtaTaskDetail } from '@/hooks/queries/iot-ota';
import { IotFirmwareDetail, IotOtaDeviceDetail } from './IotOtaRecordDetails';
import { useRef, useState } from 'react';
import { Button, Form, SideSheet, TabPane, Tabs, Tag, Toast, Typography, Upload, Spin } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form';
import { FileUp } from 'lucide-react';
import ConfigurableTable from '@/components/ConfigurableTable';
import { createOperationColumn } from '@/components/ResponsiveTableActions';
import { FilterSelect, KeywordInput, StatusSelect } from '@/components/search-filters';
import { CreateButton } from '@/components/toolbar-controls';
import AppModal from '@/components/AppModal';
import {
  EMPTY_PLACEHOLDER,
  copyableNoColumn,
  createdAtColumn,
  dateTimeColumn,
  renderEllipsis,
  enabledStatusColumn,
} from '@/utils/table-columns';
import { useEditModal } from '@/hooks/useEditModal';
import { usePagination } from '@/hooks/usePagination';
import { usePermission } from '@/hooks/usePermission';
import { useListSearch } from '@/hooks/useListSearch';
import { useUrlTabState } from '@/hooks/useUrlTabState';
import { useDictItems } from '@/hooks/useDictItems';
import { confirmAndDelete, deleteAction, ListSearchToolbar, listTableProps } from '@/components/list-page';
import { FormStatusRadioGroup } from '@/components/FormStatusRadioGroup';
import { abortSubmit } from '@/lib/abort-submit';
import {
  IOT_OTA_DEVICE_STATUSES,
  IOT_OTA_DEVICE_STATUS_LABELS,
  IOT_OTA_DEVICE_STATUS_OPTIONS,
  IOT_OTA_TASK_STATUSES,
  IOT_OTA_TASK_STATUS_LABELS,
  IOT_OTA_TASK_STATUS_OPTIONS,
} from '@zenith/shared/iot';
import type { IotFirmware, IotOtaTask, IotOtaTaskDevice, UpdateIotFirmwareInput } from '@zenith/shared/iot';
import {
  IotProductSelectField,
  useIotDeviceOptions,
  useIotGroupOptions,
  useIotProductOptions,
} from './components/IotSelectors';
import {
  iotFirmwareKeys,
  iotOtaTaskKeys,
  useCancelIotOtaTask,
  useCreateIotOtaTask,
  useDeleteIotFirmwares,
  useReleaseNextIotOtaBatch,
  useResumeIotOtaTask,
  useIotFirmwareList,
  useIotOtaTaskDevices,
  useIotOtaTaskList,
  useSaveIotFirmware,
  useUploadIotFirmware,
} from '@/hooks/queries/iot-ota';
import { USER_STATUSES, enumValueOf, formatBytes } from '@zenith/shared/core';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { EditFormModal } from '@/components/EditFormModal';

const { Text } = Typography;

const TASK_STATUS_COLORS = { running: 'blue', paused: 'orange', completed: 'green', cancelled: 'grey' } as const;

const DEVICE_STATUS_COLORS = {
  pending: 'grey',
  notified: 'blue',
  downloading: 'cyan',
  installing: 'indigo',
  succeeded: 'green',
  failed: 'red',
  cancelled: 'grey',
} as const;

// ─── 固件包 Tab ───────────────────────────────────────────────────────────────
interface FirmwareSearchParams {
  keyword: string;
  productId?: number;
  status?: string;
}

const defaultFirmwareSearch: FirmwareSearchParams = { keyword: '', productId: undefined, status: undefined };

function FirmwaresTab({ onCreateTask }: Readonly<{ onCreateTask: (firmware: IotFirmware) => void }>) {
  const { hasPermission } = usePermission();
  const { items: statusItems } = useDictItems('common_status');
  const { options: productOptions } = useIotProductOptions();

  const { page, pageSize, buildPagination, bind, bindKeyword, submittedParams, handleSearch, handleReset } =
    useListSearch<FirmwareSearchParams>({
      urlKey: 'firmwares',
      defaults: defaultFirmwareSearch,
      listKey: iotFirmwareKeys.lists,
    });

  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    keyword: submittedParams.keyword,
    productId: submittedParams.productId,
    status: enumValueOf(USER_STATUSES, submittedParams.status),
  });
  const listQuery = useIotFirmwareList({
    page,
    pageSize,
    ...filterQuery,
  });

  // 上传固件（multipart 手工编排，不走 useEditModal 的 JSON 语义）
  const [uploadVisible, setUploadVisible] = useState(false);
  const [uploadFormApi, setUploadFormApi] = useState<FormApi | null>(null);
  const uploadFileRef = useRef<File | null>(null);
  const uploadMutation = useUploadIotFirmware();

  async function handleUploadSubmit() {
    if (!uploadFormApi) abortSubmit();
    let values: Record<string, unknown>;
    try {
      values = (await uploadFormApi.validate()) as Record<string, unknown>;
    } catch {
      abortSubmit();
    }
    if (!uploadFileRef.current) {
      Toast.warning('请先选择固件文件');
      abortSubmit();
    }
    await uploadMutation.mutateAsync({
      file: uploadFileRef.current,
      productId: Number(values.productId),
      version: String(values.version),
      releaseNotes: values.releaseNotes ? String(values.releaseNotes) : undefined,
    });
    Toast.success('固件已上传');
    setUploadVisible(false);
    uploadFileRef.current = null;
  }

  const editModal = useEditModal<IotFirmware, UpdateIotFirmwareInput, UpdateIotFirmwareInput>({
    entityName: '固件',
    save: useSaveIotFirmware(),
    toValues: (r) => ({ releaseNotes: r.releaseNotes ?? '', status: r.status }),
    beforeSave: (values) => ({
      releaseNotes: values.releaseNotes || null,
      status: values.status,
    }),
    labelWidth: 90,
  });
  const deleteMutation = useDeleteIotFirmwares();

  const columns: ColumnProps<IotFirmware>[] = [
    {
      title: '版本',
      dataIndex: 'version',
      width: 110,
      render: (v: string, row: IotFirmware) => (
        <EntityRefBadge
          entityRef={{ type: 'iot.firmware', key: String(row.id) }}
          capabilities={{ view: true, open: true }}
        >
          v{v}
        </EntityRefBadge>
      ),
    },
    { title: '所属产品', dataIndex: 'productName', width: 170, render: (v: string | null) => renderEllipsis(v) },
    { title: '文件名', dataIndex: 'fileName', width: 180, render: (v: string) => renderEllipsis(v) },
    {
      title: '大小',
      dataIndex: 'size',
      width: 90,
      align: 'right',
      render: (v: number) => formatBytes(v),
    },
    copyableNoColumn('SHA256', 'sha256', { width: 150 }),
    { title: '任务数', dataIndex: 'taskCount', width: 80, align: 'right' },
    {
      title: '发布说明',
      dataIndex: 'releaseNotes',
      minWidth: 200,
      render: (v: string | null) => (v ? renderEllipsis(v) : EMPTY_PLACEHOLDER),
    },
    createdAtColumn,
    enabledStatusColumn(),
    createOperationColumn<IotFirmware>({
      width: 150,
      desktopInlineKeys: ['upgrade'],
      actions: (record) => [
        ...(hasPermission('iot:ota:task:create')
          ? [
              {
                key: 'upgrade',
                label: '发起升级',
                disabled: record.status !== 'enabled' || !record.fileId,
                disabledReason:
                  record.status !== 'enabled' ? '固件已禁用' : !record.fileId ? '固件文件已删除' : undefined,
                onClick: () => onCreateTask(record),
              },
            ]
          : []),
        ...(hasPermission('iot:ota:firmware:manage')
          ? [
              {
                key: 'edit',
                label: '编辑',
                onClick: () => editModal.openEdit(record),
              },
            ]
          : []),
        deleteAction({
          hidden: !hasPermission('iot:ota:firmware:manage'),
          disabled: (record.taskCount ?? 0) > 0,
          disabledReason: (record.taskCount ?? 0) > 0 ? '存在升级任务' : undefined,
          title: `确定要删除固件 v${record.version} 吗？`,
          content: '托管文件一并回收，不可恢复',
          run: () => deleteMutation.mutateAsync([record.id]),
        }),
      ],
    }),
  ];

  return (
    <>
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="搜索版本 / 文件名..." {...bindKeyword('keyword')} />}
        filters={
          <>
            <FilterSelect<number> placeholder="全部产品" items={productOptions} {...bind('productId')} />
            <StatusSelect items={statusItems} {...bind('status')} />
          </>
        }
        onSearch={handleSearch}
        onReset={handleReset}
        create={
          <CreateButton
            permission="iot:ota:firmware:manage"
            onClick={() => {
              setUploadVisible(true);
              uploadFileRef.current = null;
            }}
          >
            上传固件
          </CreateButton>
        }
        filterTitle="筛选条件"
      />
      <ConfigurableTable<IotFirmware>
        columns={columns}
        {...listTableProps(listQuery, {
          pagination: buildPagination,
          empty: '暂无固件包，点击「上传固件」发布第一个版本',
        })}
      />

      {/* 上传固件 */}
      <AppModal
        title="上传固件"
        visible={uploadVisible}
        onCancel={() => setUploadVisible(false)}
        onOk={handleUploadSubmit}
        okButtonProps={{ loading: uploadMutation.isPending }}
        width={560}
        closeOnEsc
      >
        <Form labelPosition="left" labelWidth={100} getFormApi={(api) => setUploadFormApi(api)}>
          <IotProductSelectField />
          <Form.Input
            field="version"
            label="版本号"
            placeholder="如 2.0.0"
            extraText="语义化版本，同产品唯一；设备上报一致即判定升级成功"
            rules={[
              { required: true, message: '版本号不能为空' },
              { pattern: /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/, message: '需为语义化格式，如 1.2.3 或 1.2.3-beta.1' },
            ]}
          />
          <Form.Slot label="固件文件">
            <Upload
              accept=".bin,.hex,.img,.zip,.gz,.tar"
              limit={1}
              action=""
              beforeUpload={({ file }) => {
                uploadFileRef.current = file.fileInstance ?? null;
                return false;
              }}
              onRemove={() => {
                uploadFileRef.current = null;
              }}
            >
              <Button icon={<FileUp size={14} />}>选择文件</Button>
            </Upload>
            <Text type="tertiary" size="small">
              SHA256 由服务端计算并随升级通知下发，设备侧校验完整性
            </Text>
          </Form.Slot>
          <Form.TextArea
            field="releaseNotes"
            label="发布说明"
            rows={3}
            placeholder="本版本变更说明（选填）"
            maxCount={4000}
          />
        </Form>
      </AppModal>

      {/* 编辑固件 */}
      <EditFormModal modal={editModal} width={520}>
        <Form.TextArea field="releaseNotes" label="发布说明" rows={3} maxCount={4000} />
        <FormStatusRadioGroup extraText="禁用后不可再发起升级任务" />
      </EditFormModal>
    </>
  );
}

// ─── 升级任务 Tab ─────────────────────────────────────────────────────────────
interface TaskSearchParams {
  keyword: string;
  status?: string;
}

const defaultTaskSearch: TaskSearchParams = { keyword: '', status: undefined };

function OtaTasksTab({
  detailTask,
  onOpenDetail,
}: Readonly<{
  detailTask: IotOtaTask | null;
  onOpenDetail: (task: IotOtaTask | null) => void;
}>) {
  const { hasPermission } = usePermission();
  const { page, pageSize, buildPagination, bind, bindKeyword, submittedParams, handleSearch, handleReset } =
    useListSearch<TaskSearchParams>({ urlKey: 'otaTasks', defaults: defaultTaskSearch, listKey: iotOtaTaskKeys.lists });

  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    keyword: submittedParams.keyword,
    status: enumValueOf(IOT_OTA_TASK_STATUSES, submittedParams.status),
  });
  const listQuery = useIotOtaTaskList({
    page,
    pageSize,
    ...filterQuery,
  });

  const cancelMutation = useCancelIotOtaTask();
  const releaseMutation = useReleaseNextIotOtaBatch();
  const resumeMutation = useResumeIotOtaTask();

  const columns: ColumnProps<IotOtaTask>[] = [
    { title: '任务', dataIndex: 'title', minWidth: 210, render: (v: string) => renderEllipsis(v) },
    { title: '所属产品', dataIndex: 'productName', width: 170, render: (v: string | null) => renderEllipsis(v) },
    {
      title: '目标版本',
      dataIndex: 'firmwareVersion',
      width: 100,
      render: (v: string) => <Text code>v{v}</Text>,
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 90,
      render: (v: IotOtaTask['status']) => (
        <Tag size="small" color={TASK_STATUS_COLORS[v]}>
          {IOT_OTA_TASK_STATUS_LABELS[v]}
        </Tag>
      ),
    },
    {
      title: '批次',
      width: 100,
      render: (_: unknown, r: IotOtaTask) =>
        r.batchSize ? (
          <Text size="small" style={{ whiteSpace: 'nowrap' }}>
            {r.currentBatch} / {r.totalBatches ?? EMPTY_PLACEHOLDER} 批
          </Text>
        ) : (
          <Text size="small" type="tertiary">
            全量
          </Text>
        ),
    },
    {
      title: '进度',
      width: 80,
      align: 'right',
      render: (_: unknown, r: IotOtaTask) => {
        const done = r.succeededCount + r.failedCount;
        const percent = r.totalCount > 0 ? Math.round((done / r.totalCount) * 100) : 0;
        return <span style={{ whiteSpace: 'nowrap' }}>{percent}%</span>;
      },
    },
    {
      title: '成功 / 失败',
      width: 190,
      render: (_: unknown, r: IotOtaTask) => (
        <Text size="small" type="tertiary" style={{ whiteSpace: 'nowrap' }}>
          成功 {r.succeededCount} · 失败 {r.failedCount} / {r.totalCount}
        </Text>
      ),
    },
    { title: '超时(分)', dataIndex: 'timeoutMinutes', width: 90, align: 'right' },
    createdAtColumn,
    createOperationColumn<IotOtaTask>({
      width: 120,
      desktopInlineKeys: ['detail'],
      actions: (record) => {
        const canRelease =
          (record.status === 'running' || record.status === 'paused') &&
          record.batchSize != null &&
          record.currentBatch < (record.totalBatches ?? 1);
        return [
          { key: 'detail', label: '明细', onClick: () => onOpenDetail(record) },
          ...(hasPermission('iot:ota:task:create') && canRelease
            ? [
                {
                  key: 'release',
                  label: '放量下一批',
                  onClick: () => {
                    void releaseMutation.mutateAsync({ params: { id: record.id } }).then(() => {
                      Toast.success('下一批已放量');
                    });
                  },
                },
              ]
            : []),
          ...(hasPermission('iot:ota:task:create') && record.status === 'paused'
            ? [
                {
                  key: 'resume',
                  label: '恢复',
                  onClick: () => {
                    void resumeMutation.mutateAsync({ params: { id: record.id } }).then(() => {
                      Toast.success('任务已恢复');
                    });
                  },
                },
              ]
            : []),
          ...(hasPermission('iot:ota:task:create') && (record.status === 'running' || record.status === 'paused')
            ? [
                {
                  key: 'cancel',
                  label: '取消',
                  danger: true,
                  onClick: () => {
                    confirmAndDelete({
                      title: `确定要取消任务「${record.title}」吗？`,
                      content: '未终态设备将标记为已取消；已升级成功的设备不受影响',
                      run: () => cancelMutation.mutateAsync({ params: { id: record.id } }),
                      successMessage: '任务已取消',
                    });
                  },
                },
              ]
            : []),
        ];
      },
    }),
  ];

  return (
    <>
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="搜索任务 / 版本..." {...bindKeyword('keyword')} />}
        filters={<StatusSelect items={IOT_OTA_TASK_STATUS_OPTIONS} {...bind('status')} />}
        onSearch={handleSearch}
        onReset={handleReset}
        filterTitle="筛选条件"
      />
      <ConfigurableTable<IotOtaTask>
        columns={columns}
        {...listTableProps(listQuery, {
          pagination: buildPagination,
          empty: '暂无升级任务，在「固件包」页签对固件「发起升级」',
        })}
      />
      <OtaTaskDetailDrawer task={detailTask} onClose={() => onOpenDetail(null)} />
    </>
  );
}

/** 任务明细抽屉：设备状态机 + 进度轮询 */
function OtaTaskDetailDrawer({
  task: initialTask,
  onClose,
}: Readonly<{ task: IotOtaTask | null; onClose: () => void }>) {
  const detailQuery = useIotOtaTaskDetail(initialTask?.id);
  const task = detailQuery.data ?? initialTask;
  const { page, pageSize, setPage, buildPagination } = usePagination(10);
  const [status, setStatus] = useState<string | undefined>();
  const devicesQuery = useIotOtaTaskDevices(
    task?.id ?? null,
    { page, pageSize, status: enumValueOf(IOT_OTA_DEVICE_STATUSES, status) },
    task?.status === 'running',
  );

  const columns: ColumnProps<IotOtaTaskDevice>[] = [
    {
      title: '设备',
      dataIndex: 'deviceName',
      width: 150,
      render: (v: string | null, row: IotOtaTaskDevice) => (
        <EntityRefBadge
          entityRef={{ type: 'iot.ota-device', key: String(row.id) }}
          capabilities={{ view: true, open: true }}
        >
          {v || row.deviceSn || '设备升级结果'}
        </EntityRefBadge>
      ),
    },
    {
      title: 'SN',
      dataIndex: 'deviceSn',
      width: 180,
      render: (v: string | null) =>
        v ? (
          <Text type="tertiary" size="small" style={{ whiteSpace: 'nowrap' }}>
            {v}
          </Text>
        ) : (
          EMPTY_PLACEHOLDER
        ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      width: 100,
      render: (v: IotOtaTaskDevice['status'], r: IotOtaTaskDevice) => (
        <Tag size="small" color={DEVICE_STATUS_COLORS[v]}>
          {IOT_OTA_DEVICE_STATUS_LABELS[v]}
          {v === 'failed' && r.errorMsg ? `：${r.errorMsg}` : ''}
        </Tag>
      ),
    },
    {
      title: '进度',
      width: 90,
      align: 'right',
      render: (_: unknown, r: IotOtaTaskDevice) => <span style={{ whiteSpace: 'nowrap' }}>{r.progress}%</span>,
    },
    {
      title: '原版本',
      dataIndex: 'fromVersion',
      width: 90,
      render: (v: string | null) => (v ? <Text code>v{v}</Text> : EMPTY_PLACEHOLDER),
    },
    dateTimeColumn<IotOtaTaskDevice>('通知时间', 'notifiedAt'),
    dateTimeColumn<IotOtaTaskDevice>('完成时间', 'finishedAt'),
  ];

  return (
    <SideSheet
      title={task ? `升级明细 · ${task.title}` : ''}
      visible={task !== null}
      onCancel={onClose}
      width={780}
      closeOnEsc
    >
      {task && (
        <>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
            <StatusSelect
              items={IOT_OTA_DEVICE_STATUS_OPTIONS}
              value={status}
              onChange={(v) => {
                setStatus(v);
                setPage(1);
              }}
            />
            {task.status === 'running' && (
              <Text type="tertiary" size="small">
                进行中任务每 5 秒自动刷新
              </Text>
            )}
          </div>
          <ConfigurableTable
            columnSettingsKey="iot-ota-task-devices"
            columns={columns}
            {...listTableProps(devicesQuery, {
              pagination: buildPagination,
              empty: '暂无设备明细',
              loadingMode: 'initial',
            })}
          />
          <EntityContextView entityType="iot.ota-task" entityKey={String(task.id)} />
        </>
      )}
    </SideSheet>
  );
}

// ─── 发起升级弹窗（固件页签触发，创建后切到任务页签）──────────────────────────
function CreateTaskModal({
  firmware,
  onClose,
  onCreated,
}: Readonly<{
  firmware: IotFirmware | null;
  onClose: () => void;
  onCreated: () => void;
}>) {
  const [formApi, setFormApi] = useState<FormApi | null>(null);
  const createMutation = useCreateIotOtaTask();
  const { items: groups } = useIotGroupOptions();
  const { items: deviceItems } = useIotDeviceOptions(firmware?.productId, firmware !== null);
  const deviceOptions = deviceItems
    .filter((d) => d.firmwareVersion !== firmware?.version)
    .map((d) => ({ value: d.id, label: `${d.name}（${d.sn}）` }));
  const [target, setTarget] = useState<'all' | 'group' | 'devices'>('all');

  async function handleSubmit() {
    if (!firmware || !formApi) abortSubmit();
    let values: Record<string, unknown>;
    try {
      values = (await formApi.validate()) as Record<string, unknown>;
    } catch {
      abortSubmit();
    }
    await createMutation.mutateAsync({
      body: {
        firmwareId: firmware.id,
        allDevices: target === 'all' ? true : undefined,
        groupId: target === 'group' ? (values.groupId as number) : undefined,
        deviceIds: target === 'devices' ? (values.deviceIds as number[]) : undefined,
        timeoutMinutes: (values.timeoutMinutes as number) || 30,
        batchSize: (values.batchSize as number | undefined) ?? null,
        failureThreshold: (values.failureThreshold as number | undefined) ?? null,
      },
    });
    Toast.success('升级任务已创建，可在「升级任务」页签跟进进度');
    onClose();
    onCreated();
  }

  return (
    <AppModal
      title={firmware ? `发起升级 · v${firmware.version}` : ''}
      visible={firmware !== null}
      onCancel={onClose}
      onOk={handleSubmit}
      okButtonProps={{ loading: createMutation.isPending }}
      width={560}
      closeOnEsc
    >
      {firmware && (
        <Form
          key={firmware.id}
          labelPosition="left"
          labelWidth={100}
          getFormApi={(api) => setFormApi(api)}
          initValues={{ timeoutMinutes: 30 }}
        >
          <Form.Slot label="升级范围">
            <Tabs type="button" collapsible="auto" activeKey={target} onChange={(k) => setTarget(k as typeof target)}>
              <TabPane tab="产品全部设备" itemKey="all" />
              <TabPane tab="按分组" itemKey="group" />
              <TabPane tab="选设备" itemKey="devices" />
            </Tabs>
          </Form.Slot>
          {target === 'group' && (
            <Form.Select
              field="groupId"
              label="目标分组"
              placeholder="选择分组"
              style={{ width: '100%' }}
              optionList={groups.map((g) => ({ value: g.id, label: `${g.name}（${g.deviceCount ?? 0} 台）` }))}
              rules={[{ required: true, message: '请选择分组' }]}
            />
          )}
          {target === 'devices' && (
            <Form.Select
              field="deviceIds"
              label="目标设备"
              placeholder="选择设备（可多选）"
              multiple
              showClear
              style={{ width: '100%' }}
              maxTagCount={2}
              showRestTagsPopover
              optionList={deviceOptions}
              rules={[{ required: true, message: '请选择目标设备' }]}
            />
          )}
          <Form.InputNumber
            field="timeoutMinutes"
            label="超时(分钟)"
            min={5}
            max={1440}
            style={{ width: 160 }}
            extraText="超过该时长未完成的设备判为失败"
          />
          <div style={{ display: 'flex', gap: 12 }}>
            <Form.InputNumber
              field="batchSize"
              label="灰度批次"
              min={1}
              max={10000}
              showClear
              hideButtons
              style={{ width: 140 }}
              placeholder="留空 = 全量"
              extraText="首批 N 台，手动放量推进"
            />
            <Form.InputNumber
              field="failureThreshold"
              label="熔断阈值(%)"
              min={1}
              max={100}
              showClear
              hideButtons
              style={{ width: 140 }}
              placeholder="留空 = 不熔断"
              extraText="已放量批失败率达标即自动暂停"
            />
          </div>
          <Text type="tertiary" size="small">
            仅产品匹配、已启用且版本不同的设备会进入任务；WS 在线设备立即推送，离线设备心跳时补收。
          </Text>
        </Form>
      )}
    </AppModal>
  );
}

// ─── 页面 ─────────────────────────────────────────────────────────────────────
const OTA_TABS = ['firmwares', 'tasks'] as const;

export default function IotOtaPage() {
  const [activeTab, setActiveTab] = useUrlTabState(OTA_TABS, 'firmwares');
  const [taskFirmware, setTaskFirmware] = useState<IotFirmware | null>(null);
  const [detailTask, setDetailTask] = useState<IotOtaTask | null>(null);
  const [deepTaskId, setDeepTaskId] = useState<number | null>(null);
  const [firmwareId, setFirmwareId] = useState<number | null>(null);
  const [otaDeviceId, setOtaDeviceId] = useState<number | null>(null);
  const deepTaskQuery = useIotOtaTaskDetail(deepTaskId ?? undefined);
  useListDeepLink(
    ['otaTaskId', 'otaDeviceId', 'firmwareId'],
    (p) => {
      const taskId = parseIotDetailId(p.otaTaskId);
      const deviceId = parseIotDetailId(p.otaDeviceId);
      const linkedFirmwareId = parseIotDetailId(p.firmwareId);
      if (taskId === undefined && deviceId === undefined && linkedFirmwareId === undefined) return;
      setDetailTask(null);
      setDeepTaskId(taskId ?? null);
      setOtaDeviceId(deviceId ?? null);
      setFirmwareId(linkedFirmwareId ?? null);
    },
    {
      getNextParams: (p) => {
        if (parseIotDetailId(p.firmwareId) !== undefined) return { tab: 'firmwares' };
        if (parseIotDetailId(p.otaTaskId) !== undefined || parseIotDetailId(p.otaDeviceId) !== undefined) {
          return { tab: 'tasks' };
        }
        return undefined;
      },
    },
  );
  const openTask = (task: IotOtaTask | null) => {
    setDeepTaskId(null);
    setDetailTask(task);
  };

  return (
    <div className="page-container page-tabs-page">
      <Tabs
        type="line"
        collapsible="auto"
        activeKey={activeTab}
        onChange={(k) => setActiveTab(k as (typeof OTA_TABS)[number])}
      >
        <TabPane tab="固件包" itemKey="firmwares">
          <FirmwaresTab onCreateTask={setTaskFirmware} />
        </TabPane>
        <TabPane tab="升级任务" itemKey="tasks">
          <OtaTasksTab
            detailTask={deepTaskId !== null ? (deepTaskQuery.data ?? null) : detailTask}
            onOpenDetail={openTask}
          />
        </TabPane>
      </Tabs>
      <SideSheet
        title="升级任务详情"
        width={780}
        visible={deepTaskId !== null && !deepTaskQuery.data}
        onCancel={() => setDeepTaskId(null)}
      >
        {deepTaskQuery.isLoading ? <Spin /> : <Text type="danger">升级任务不存在或无权查看</Text>}
      </SideSheet>
      <IotFirmwareDetail id={firmwareId} onClose={() => setFirmwareId(null)} />
      <IotOtaDeviceDetail id={otaDeviceId} onClose={() => setOtaDeviceId(null)} />
      <CreateTaskModal
        firmware={taskFirmware}
        onClose={() => setTaskFirmware(null)}
        onCreated={() => setActiveTab('tasks')}
      />
    </div>
  );
}
