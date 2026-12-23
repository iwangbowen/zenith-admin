import { entityRelationColumn } from '@/components/entity-relations/entity-relation-columns';
import { useEffect, useState } from 'react';
import { optionalNumberField, usePageSearch } from '@/lib/page-search';
import { PAYMENT_CHANNEL_TAG_COLOR } from '@/utils/payment';
import { Descriptions, Tag, Toast } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import ConfigurableTable from '@/components/ConfigurableTable';
import { formatDateTime, formatDateTimeRangeForApi } from '@/utils/date';
import { enumValueOf } from '@zenith/shared/core';
import {
  PAYMENT_CHANNELS,
  PAYMENT_CHANNEL_LABELS,
  PAYMENT_CHANNEL_OPTIONS,
  paymentNotifyLogSortFields,
} from '@zenith/shared/payment';
import type { PaymentChannel, PaymentNotifyLog } from '@zenith/shared/payment';
import { paymentLogKeys, usePaymentLogDetail, usePaymentLogList } from '@/hooks/queries/payment-logs';
import { ListSearchToolbar } from '@/components/list-page';
import { DateRangeFilter, FilterSelect, KeywordInput } from '@/components/search-filters';
import { copyableNoColumn, dateTimeColumn, renderEllipsis, useServerTableSort } from '@/utils/table-columns';
import { JsonBlock } from '@/components/JsonBlock';
import { PaymentExpandedDetail } from './payment-expanded-detail';
import AppModal from '@/components/AppModal';
import { EntityContextView } from '@/components/entity-relations/EntityRelationButton';
import { useListPage } from '@/hooks/useListPage';

const NOTIFY_SCENES = ['payment', 'refund'] as const;

interface SearchParams {
  keyword: string;
  channel?: string;
  scene?: string;
  signatureValid?: string;
  timeRange: [Date, Date] | null;
}
const defaultSearch: SearchParams = {
  keyword: '',
  channel: undefined,
  scene: undefined,
  signatureValid: undefined,
  timeRange: null,
};

function formatRaw(raw: string | null | undefined): string {
  if (!raw) return '';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

const paymentLogsSearch = {
  notifyLogId: optionalNumberField({ integer: true, positive: true }),
};

export default function PaymentLogsPage() {
  const pageSearch = usePageSearch(paymentLogsSearch);
  const linkedLogId = pageSearch.values.notifyLogId;
  const setPageSearch = pageSearch.set;
  const [detailLogId, setDetailLogId] = useState<number>();
  const linkedLogQuery = usePaymentLogDetail(linkedLogId, linkedLogId !== undefined);
  const detailLogQuery = usePaymentLogDetail(detailLogId, detailLogId !== undefined);
  const detailLog = detailLogQuery.data ?? (detailLogId === linkedLogId ? linkedLogQuery.data : undefined);
  useEffect(() => {
    if (!linkedLogId) return;
    if (linkedLogQuery.isError) Toast.error('回调日志不存在或无权查看');
    else if (linkedLogQuery.data) setDetailLogId(linkedLogId);
    else return;
    setPageSearch({ notifyLogId: undefined }, { replace: true });
  }, [linkedLogId, linkedLogQuery.data, linkedLogQuery.isError, setPageSearch]);
  function closeDetail() {
    setDetailLogId(undefined);
    if (linkedLogId === undefined) return;
    setPageSearch({ notifyLogId: undefined }, { replace: true });
  }
  const { sort, sortColumn, changeSort } = useServerTableSort(paymentNotifyLogSortFields, { urlKey: 'list' });
  const { bind, bindKeyword, handleSearch, handleReset, setPage, tableProps } = useListPage({
    urlKey: 'list',
    defaults: defaultSearch,
    listKey: paymentLogKeys.lists,
    useList: usePaymentLogList,
    extraQuery: sort,
    toQuery: (s) => ({
      keyword: s.keyword,
      channel: enumValueOf(PAYMENT_CHANNELS, s.channel),
      scene: enumValueOf(NOTIFY_SCENES, s.scene),
      signatureValid: s.signatureValid === undefined ? undefined : s.signatureValid === 'true',
      ...formatDateTimeRangeForApi(s.timeRange),
    }),
  });

  const columns: ColumnProps<PaymentNotifyLog>[] = [
    // 订单号置于首列承载展开箭头；内部日志 ID 移入展开详情
    copyableNoColumn('订单号', 'orderNo', { width: 300 }),
    entityRelationColumn<PaymentNotifyLog>('payment.notify-log', (record) => record.id),
    {
      title: '渠道',
      dataIndex: 'channel',
      width: 100,
      render: (v: PaymentChannel) => <Tag color={PAYMENT_CHANNEL_TAG_COLOR[v]}>{PAYMENT_CHANNEL_LABELS[v]}</Tag>,
    },
    {
      title: '场景',
      dataIndex: 'scene',
      width: 100,
      render: (v: string) => (v === 'refund' ? '退款回调' : '支付回调'),
    },
    {
      title: '验签',
      dataIndex: 'signatureValid',
      width: 90,
      render: (v: boolean) => <Tag color={v ? 'green' : 'red'}>{v ? '通过' : '失败'}</Tag>,
    },
    { title: '结果', dataIndex: 'result', width: 150, render: renderEllipsis },
    { title: '说明', dataIndex: 'message', width: 220, render: renderEllipsis },
    { title: 'IP', dataIndex: 'ip', width: 150, render: renderEllipsis },
    { ...dateTimeColumn('时间', 'createdAt'), ...sortColumn('createdAt') },
  ];

  /** 行内展开：请求头与原始 Body（无内容的行不可展开） */
  const renderExpanded = (r?: PaymentNotifyLog) =>
    r ? (
      <PaymentExpandedDetail
        meta={`日志 ID：${r.id}`}
        sections={[
          { title: '请求头', visible: Boolean(r.headers), content: <JsonBlock value={formatRaw(r.headers)} /> },
          { title: '原始 Body', content: <JsonBlock value={formatRaw(r.rawBody) || '（无）'} /> },
        ]}
      />
    ) : null;

  return (
    <div className="page-container">
      <ListSearchToolbar
        keyword={<KeywordInput placeholder="订单号..." {...bindKeyword('keyword')} width={200} />}
        filters={
          <>
            <FilterSelect placeholder="全部渠道" items={PAYMENT_CHANNEL_OPTIONS} {...bind('channel')} />
            <FilterSelect
              placeholder="全部场景"
              items={[
                { value: 'payment', label: '支付回调' },
                { value: 'refund', label: '退款回调' },
              ]}
              {...bind('scene')}
            />
            <FilterSelect
              placeholder="全部验签结果"
              items={[
                { value: 'true', label: '验签通过' },
                { value: 'false', label: '验签失败' },
              ]}
              {...bind('signatureValid')}
              width={140}
            />
            <DateRangeFilter {...bind('timeRange')} />
          </>
        }
        onSearch={handleSearch}
        onReset={handleReset}
        filterTitle="支付回调日志筛选"
      />

      <ConfigurableTable
        columns={columns}
        empty="暂无数据"
        onChange={(change) => changeSort(change, () => setPage(1))}
        {...tableProps}
        expandedRowRender={renderExpanded}
        rowExpandable={(r) => !!(r && (r.rawBody || r.headers))}
        expandRowByClick
      />
      <AppModal
        title={detailLog ? `渠道回调 #${detailLog.id}` : '渠道回调详情'}
        visible={detailLogId !== undefined}
        onCancel={closeDetail}
        width={760}
        footer={null}
        closeOnEsc
      >
        {detailLog && (
          <>
            <Descriptions
              align="plain"
              layout="horizontal"
              column={2}
              data={[
                { key: '订单号', value: detailLog.orderNo ?? '—' },
                { key: '渠道', value: PAYMENT_CHANNEL_LABELS[detailLog.channel] },
                { key: '场景', value: detailLog.scene === 'refund' ? '退款回调' : '支付回调' },
                {
                  key: '验签',
                  value: (
                    <Tag color={detailLog.signatureValid ? 'green' : 'red'}>
                      {detailLog.signatureValid ? '通过' : '失败'}
                    </Tag>
                  ),
                },
                { key: '结果', value: detailLog.result ?? '—' },
                { key: '说明', value: detailLog.message ?? '—' },
                { key: 'IP', value: detailLog.ip ?? '—' },
                { key: '时间', value: formatDateTime(detailLog.createdAt) },
              ]}
            />
            <EntityContextView entityType="payment.notify-log" entityKey={String(detailLog.id)} />
            <PaymentExpandedDetail
              meta={`日志 ID：${detailLog.id}`}
              sections={[
                {
                  title: '请求头',
                  visible: Boolean(detailLog.headers),
                  content: <JsonBlock value={formatRaw(detailLog.headers)} />,
                },
                { title: '原始 Body', content: <JsonBlock value={formatRaw(detailLog.rawBody) || '（无）'} /> },
              ]}
            />
          </>
        )}
      </AppModal>
    </div>
  );
}
