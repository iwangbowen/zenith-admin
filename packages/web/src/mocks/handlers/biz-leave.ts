import { bizLeaveContract } from '@zenith/shared/biz';
import type { BizLeave } from '@zenith/shared/biz';
import { mock } from '@/mocks/utils/contract';
import { removeByIds, requireItem } from '@/mocks/utils/crud';
import { badRequest } from '@/mocks/utils/handlers';
import { mockBizLeaves, getNextLeaveId } from '@/mocks/data/biz-leave';
import {
  getMockBusinessContext,
  previewMockBusinessWorkflow,
  requireMockBusinessInstance,
  resolveMockBusinessDefinition,
  startMockBusinessWorkflow,
  syncMockWorkflowBusinessResult,
} from '@/mocks/utils/workflow-business';
import { mockDateTime } from '@/mocks/utils/date';
import { filterByKeyword } from '@/mocks/utils/filter';
import {
  allocateMockBusinessNumber,
  attachMockBusinessNumber,
  withMockNumberingTransaction,
} from '@/mocks/utils/numbering';
import { mockUsers } from '@/mocks/data/users';
import { mockDepartments } from '@/mocks/data/departments';
import { mockTenants } from '@/mocks/data/tenants';

export const bizLeaveHandlers = [
  // 列表（我的请假）
  mock(bizLeaveContract.list, ({ query, ok, paginate }) => {
    const keyword = (query.keyword ?? '').trim().toLowerCase();
    let list = [...mockBizLeaves].sort((a, b) => b.id - a.id);
    if (query.status) list = list.filter((l) => l.status === query.status);
    if (keyword) list = filterByKeyword(list, keyword, [(l) => l.leaveNo, (l) => l.reason], { caseInsensitive: true });
    const sortBy = query.sortBy;
    if (sortBy === 'startDate' || sortBy === 'days' || sortBy === 'createdAt') {
      const direction = query.sortOrder === 'asc' ? 1 : -1;
      list.sort((a, b) => {
        const va = a[sortBy];
        const vb = b[sortBy];
        return (
          direction *
            (typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb))) ||
          b.id - a.id
        );
      });
    }
    return ok(paginate(list));
  }),

  mock(bizLeaveContract.workflowPreview, ({ ok }) =>
    ok(previewMockBusinessWorkflow(resolveMockBusinessDefinition('请假审批'))),
  ),

  mock(bizLeaveContract.workflowContext, ({ params, query, ok }) => {
    const leave = requireItem(mockBizLeaves, params.id, '请假单不存在', { status: 404 });
    return ok(
      getMockBusinessContext(
        'biz_leave',
        leave.id,
        leave.status === 'draft' ? null : leave.workflowInstanceId,
        query.instanceId,
      ),
    );
  }),

  // 审批查看详情：指定轮次必须关联当前业务记录。
  mock(bizLeaveContract.approvalDetail, ({ params, query, ok }) => {
    requireMockBusinessInstance('biz_leave', params.id, query.instanceId);
    const leave = requireItem(mockBizLeaves, params.id, '请假单不存在');
    return ok(leave);
  }),

  // 提交审批：保存业务关联，创建同源流程快照与待办任务。
  mock(bizLeaveContract.submit, ({ params, ok }) => {
    const leave = requireItem(mockBizLeaves, params.id, '请假单不存在');
    if (leave.status !== 'draft') return badRequest('该请假单已提交，无法重复提交');
    const instance = startMockBusinessWorkflow({
      definition: resolveMockBusinessDefinition('请假审批'),
      bizType: 'biz_leave',
      bizId: leave.id,
      title: `请假申请 - ${leave.applicantName ?? '管理员'} - ${leave.startDate}`,
      variables: { days: leave.days, leaveType: leave.leaveType },
      initiatorId: leave.applicantId ?? 1,
      initiatorName: leave.applicantName,
      tenantId: leave.tenantId,
    });
    leave.status = 'pending';
    leave.workflowInstanceId = instance.id;
    leave.workflowStatus = instance.status;
    leave.updatedAt = instance.updatedAt;
    syncMockWorkflowBusinessResult(instance);
    return ok(leave, '已提交审批');
  }),

  // 重新编辑：驳回/取消 → 草稿（旧实例已终态，重新提交将发起新流程）
  mock(bizLeaveContract.reopen, ({ params, ok }) => {
    const leave = requireItem(mockBizLeaves, params.id, '请假单不存在');
    if (leave.status !== 'rejected' && leave.status !== 'cancelled') {
      return badRequest('仅已驳回或已取消的请假单可重新编辑');
    }
    leave.status = 'draft';
    leave.workflowInstanceId = null;
    leave.workflowStatus = null;
    leave.updatedAt = mockDateTime();
    return ok(leave, '已转为草稿');
  }),

  mock(bizLeaveContract.detail, ({ params, ok }) => {
    const leave = requireItem(mockBizLeaves, params.id, '请假单不存在');
    return ok(leave);
  }),

  // 新建（草稿）：body 即 CreateBizLeaveInput（已校验、已补默认值）
  mock(bizLeaveContract.create, ({ body, ok }) => {
    const now = mockDateTime();
    return withMockNumberingTransaction(() => {
      const id = getNextLeaveId();
      const actor = mockUsers.find((user) => user.id === 1);
      const tenantId = actor?.tenantId ?? null;
      const department = mockDepartments.find((item) => item.id === actor?.departmentId);
      const tenant = mockTenants.find((item) => item.id === tenantId);
      const leaveNo = allocateMockBusinessNumber({
        scene: 'biz.leave',
        tenantId,
        allocationKey: String(id),
        context: {
          categoryCode: body.leaveType,
          username: actor?.username ?? 'admin',
          nickname: actor?.nickname ?? '管理员',
          tenantCode: tenant?.code ?? 'platform',
          ...(department
            ? { departmentId: department.id, departmentCode: department.code, departmentName: department.name }
            : {}),
        },
      });
      const leave: BizLeave = {
        id,
        leaveNo,
        leaveType: body.leaveType,
        startDate: body.startDate,
        endDate: body.endDate,
        days: body.days,
        reason: body.reason ?? null,
        status: 'draft',
        workflowInstanceId: null,
        workflowStatus: null,
        applicantId: 1,
        applicantName: '管理员',
        tenantId,
        createdAt: now,
        updatedAt: now,
      };
      mockBizLeaves.unshift(leave);
      attachMockBusinessNumber({ scene: 'biz.leave', tenantId, number: leaveNo, businessKey: String(id) });
      return ok(leave, '创建成功');
    }, [mockBizLeaves]);
  }),

  // 编辑（仅草稿）
  mock(bizLeaveContract.update, ({ params, body, ok }) => {
    const leave = requireItem(mockBizLeaves, params.id, '请假单不存在');
    if (leave.status !== 'draft') return badRequest('仅草稿状态可编辑');
    Object.assign(leave, {
      leaveType: body.leaveType ?? leave.leaveType,
      startDate: body.startDate ?? leave.startDate,
      endDate: body.endDate ?? leave.endDate,
      days: body.days ?? leave.days,
      reason: body.reason ?? leave.reason,
      updatedAt: mockDateTime(),
    });
    return ok(leave, '更新成功');
  }),

  // 删除（仅草稿）
  mock(bizLeaveContract.remove, ({ params, ok }) => {
    const item = requireItem(mockBizLeaves, params.id, '请假单不存在');
    if (item.status !== 'draft') return badRequest('仅草稿状态可删除');
    removeByIds(mockBizLeaves, [params.id]);
    return ok(null, '已删除');
  }),
];
