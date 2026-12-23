import { useMemo, useRef } from 'react';
import { Button, Form } from '@douyinfe/semi-ui';
import type { ColumnProps } from '@douyinfe/semi-ui/lib/es/table';
import { Coins } from 'lucide-react';
import type { AdjustMemberPointsInput, MemberPointTransaction } from '@zenith/shared/member';
import { POINT_TX_TYPES, POINT_TX_TYPE_LABELS } from '@zenith/shared/member';
import { enumValueOf } from '@zenith/shared/core';
import { usePermission } from '@/hooks/usePermission';
import ConfigurableTable from '@/components/ConfigurableTable';
import { listTableProps } from '@/components/list-page';
import { useServerTableSort } from '@/utils/table-columns';
import { MemberSelect } from '@/components/MemberSelect';
import { memberAdminKeys, useAdjustMemberPoints, useMemberPointTransactions } from '@/hooks/queries/member-admin';
import { useEditModal } from '@/hooks/useEditModal';
import { signedNumberChange } from './member-admin-display';
import {
  MemberLedgerToolbar,
  ledgerMemberColumn,
  ledgerTailColumns,
  ledgerTypeColumn,
  ledgerTypeOptions,
  useMemberLedgerSearch,
} from './member-ledger';
import { useFilterQuery } from '@/hooks/useFilterQuery';
import { EditFormModal } from '@/components/EditFormModal';

const typeOptions = ledgerTypeOptions(POINT_TX_TYPE_LABELS);
const TYPE_COLORS: Record<string, string> = {
  earn: 'green',
  redeem: 'orange',
  expire: 'grey',
  adjust: 'blue',
  refund: 'cyan',
};

type AdjustPointFormValues = AdjustMemberPointsInput;

interface AdjustPointModalRecord {
  id: number;
}

export default function MemberPointsPage() {
  const { hasPermission } = usePermission();
  const { sort, sortColumn, changeSort } = useServerTableSort(['createdAt'] as const, { urlKey: 'list' });
  const search = useMemberLedgerSearch(memberAdminKeys.pointLists, sort);
  const { page, pageSize, buildPagination, submittedParams } = search;
  // 已提交筛选 → 契约查询参数：只映射一次
  const filterQuery = useFilterQuery({
    memberKeyword: submittedParams.memberKeyword,
    type: enumValueOf(POINT_TX_TYPES, submittedParams.type),
  });
  const listQuery = useMemberPointTransactions({
    page,
    pageSize,
    ...filterQuery,
    ...search.listSort,
  });
  const adjustMutation = useAdjustMemberPoints();
  const adjustment = useRef<{ payload: string; requestId: string } | null>(null);
  const adjustSave = useMemo(
    () => ({
      mutateAsync: async ({ values }: { id?: number; values: AdjustPointFormValues }) => {
        const payload = JSON.stringify([values.memberId, values.delta, values.remark]);
        if (adjustment.current?.payload !== payload) adjustment.current = { payload, requestId: crypto.randomUUID() };
        await adjustMutation.mutateAsync({ body: { ...values, requestId: adjustment.current.requestId } });
        adjustment.current = null;
        return { id: 0 };
      },
      isPending: adjustMutation.isPending,
    }),
    [adjustMutation],
  );
  const adjustModal = useEditModal<AdjustPointModalRecord, AdjustPointFormValues>({
    save: adjustSave,
    successMessage: () => '调整成功',
  });

  const columns: ColumnProps<MemberPointTransaction>[] = [
    ledgerMemberColumn<MemberPointTransaction>(),
    ledgerTypeColumn<MemberPointTransaction>(POINT_TX_TYPE_LABELS, TYPE_COLORS),
    { title: '变动', dataIndex: 'amount', width: 100, align: 'right', render: signedNumberChange },
    { title: '变动后', dataIndex: 'balanceAfter', width: 100, align: 'right' },
    ...ledgerTailColumns<MemberPointTransaction>(sortColumn('createdAt')),
  ];

  return (
    <div className="page-container">
      <MemberLedgerToolbar
        search={search}
        typeOptions={typeOptions}
        exportEntity="member.point-transactions"
        exportPermission="member:point:list"
        filterTitle="积分流水筛选"
        create={
          hasPermission('member:point:adjust') ? (
            <Button
              type="primary"
              icon={<Coins size={14} />}
              onClick={() => {
                adjustment.current = null;
                adjustModal.openCreate();
              }}
            >
              调整积分
            </Button>
          ) : null
        }
      />

      <ConfigurableTable<MemberPointTransaction>
        columns={columns}
        onChange={(change) => changeSort(change, () => search.setPage(1))}
        {...listTableProps(listQuery, { pagination: buildPagination, empty: '暂无积分流水' })}
      />

      <EditFormModal modal={adjustModal} title="调整会员积分" width={480}>
        <MemberSelect field="memberId" required />
        <Form.InputNumber
          field="delta"
          label="变动量"
          style={{ width: '100%' }}
          placeholder="正数增加，负数扣减"
          rules={[{ required: true, message: '请输入变动量' }]}
        />
        <Form.TextArea field="remark" label="备注" placeholder="调整原因" maxCount={256} />
      </EditFormModal>
    </div>
  );
}
