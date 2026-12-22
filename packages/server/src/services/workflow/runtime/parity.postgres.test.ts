import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { db, closeDb } from '../../../db';
import { users, workflowApprovalSlots, workflowDefinitions, workflowInstances, workflowTasks, workflowTokens, ruleExecutions } from '../../../db/schema';
import { runWithCurrentUser } from '../../../lib/context';
import { advanceAndMaterialize, checkNodeCompletion } from '../instances/materialize';
import { recordSlotOutcome, recordTaskApproval } from '../instances/approval-state';
import { listMyInstances, listPendingMine } from '../instances/queries';
import { MemoryWorkflowRuntime } from './memory';
import { createSimulationFacts } from './simulation-facts';
import { simulateWorkflow } from '../workflow-simulation.service';
import { registerEventConsumer, sealEventConsumerRegistry } from '../../../lib/domain-events/registry';
import { registerDomainEventRecorder } from '../../../lib/ports/domain-event-port';
import { recordDomainEvent, recordNewDomainEvents } from '../../platform/relations/events.service';
import type { WorkflowFlowData, WorkflowDefinitionSnapshot } from '@zenith/shared/workflow';
import { workflowMyInstanceListQuery, workflowPendingMineQuery } from '@zenith/shared/workflow';

const url = process.env.WORKFLOW_TEST_DATABASE_URL;
const integration = url && /^\/zenith_workflow_qa_[0-9]+$/.test(new URL(url).pathname) ? describe : describe.skip;

integration('PostgreSQL and memory execution parity', () => {
  let ids: number[];
  const fixtures: number[] = [];
  beforeAll(async () => {
    registerDomainEventRecorder({ record: recordDomainEvent, recordNewBatch: recordNewDomainEvents });
    registerEventConsumer({ key: 'runtime-parity-receipt', matches: () => true, handle: async () => ({ outcome: 'completed' }) });
    sealEventConsumerRegistry();
    ids = (await db.insert(users).values(['initiator','first','second','next'].map((key, index) => ({ username: 'rp-' + key + '-' + Date.now().toString(36), nickname: '运行时对照' + index, password: 'unused-test-fixture' }))).returning()).map(row => row.id);
  });
  afterAll(async () => {
    if (fixtures.length) await db.delete(workflowInstances).where(inArray(workflowInstances.definitionId, fixtures));
    if (fixtures.length) await db.delete(workflowDefinitions).where(inArray(workflowDefinitions.id, fixtures));
    if (ids?.length) await db.delete(users).where(inArray(users.id, ids));
    await closeDb();
  });
  it.each(['and', 'or', 'sequential', 'ratio', 'ratio-refusal'] as const)('matches task states and next frontier after every %s vote', async method => runWithCurrentUser({ userId: ids[0], username: 'runtime-parity', roles: ['super_admin'], tenantId: null }, async () => {
    const flow: WorkflowFlowData = {
      settings: { approverDedupMode: 'none' },
      nodes: [
        { id: 'start', position: { x: 0, y: 0 }, data: { key: 'start', type: 'start', label: '发起' } },
        { id: 'review', position: { x: 0, y: 0 }, data: { key: 'review', type: 'approve', label: '财务会审', assigneeType: 'user', assigneeIds: [ids[1], ids[2]], approveMethod: method === 'ratio-refusal' ? 'ratio' : method, approveRatio: method === 'ratio-refusal' ? 50 : 100 } },
        { id: 'next', position: { x: 0, y: 0 }, data: { key: 'next', type: 'approve', label: '总监审批', assigneeType: 'user', assigneeIds: [ids[3]] } },
        { id: 'end', position: { x: 0, y: 0 }, data: { key: 'end', type: 'end', label: '结束' } },
      ], edges: [{ id: 'a', source: 'start', target: 'review' }, { id: 'b', source: 'review', target: 'next' }, { id: 'c', source: 'next', target: 'end' }],
    };
    const [definition] = await db.insert(workflowDefinitions).values({ name: '同运行时对照-' + method, flowData: flow, status: 'published' }).returning(); fixtures.push(definition.id);
    const [instance] = await db.insert(workflowInstances).values({ definitionId: definition.id, definitionSnapshot: { id: definition.id, name: definition.name, version: 1, flowData: flow } as WorkflowDefinitionSnapshot,
      title: '真实数据库对照', initiatorId: ids[0], status: 'running', formData: {} }).returning();
    await db.transaction(tx => advanceAndMaterialize({ kind: 'seed' }, { instanceId: instance.id, initiatorId: ids[0], executor: tx, flowData: flow, formData: {}, settings: flow.settings }));
    const memory = await new MemoryWorkflowRuntime(createSimulationFacts(), { seed: 1 }).start({ id: definition.id, flowData: flow, fields: [] }, {}, ids[0]);
    const compare = async () => {
      const actual = await db.select().from(workflowTasks).where(and(eq(workflowTasks.instanceId, instance.id), inArray(workflowTasks.status, ['pending','waiting'])));
      const project = (tasks: Array<{ nodeKey: string; assigneeId: number | null; status: string; waitReason: string | null }>) => tasks.map(task => ({ nodeKey: task.nodeKey, assigneeId: task.assigneeId, status: task.status, waitReason: task.waitReason })).sort((a,b) => a.nodeKey.localeCompare(b.nodeKey) || (a.assigneeId ?? 0) - (b.assigneeId ?? 0));
      expect(project((await memory.snapshot()).tasks)).toEqual(project(actual));
    };
    await compare();
    if (method === 'or') {
      const mine = await listMyInstances(workflowMyInstanceListQuery.parse({ keyword: definition.name }));
      expect(mine.total).toBe(1);
      expect(mine.list[0]).toMatchObject({ id: instance.id, formData: {}, currentNodeKeys: ['review'], currentNodeNames: ['财务会审'] });
      expect(mine.list[0]).not.toHaveProperty('definitionSnapshot');
      const pending = await runWithCurrentUser({ userId: ids[1], username: 'runtime-parity', roles: ['super_admin'], tenantId: null }, () =>
        listPendingMine(workflowPendingMineQuery.parse({ definitionId: String(definition.id) })));
      expect(pending.total).toBe(1);
      expect(pending.list[0]).toMatchObject({ id: instance.id, currentNodeKeys: ['review'], currentNodeNames: ['财务会审'], pendingTaskNodeName: '财务会审', pendingSignaturePolicy: 'none' });
    }
    for (const id of method === 'or' ? [ids[1]] : [ids[1], ids[2]]) {
      const outcome = method === 'ratio-refusal' && id === ids[1] ? 'rejected' : 'approved';
      const [task] = await db.select().from(workflowTasks).where(and(eq(workflowTasks.instanceId, instance.id), eq(workflowTasks.nodeKey, 'review'), eq(workflowTasks.assigneeId, id), eq(workflowTasks.status, 'pending')));
      expect(task).toBeDefined();
      if (method === 'or') {
        await expect(db.transaction(async tx => {
          await tx.update(workflowApprovalSlots).set({ currentTaskId: null }).where(eq(workflowApprovalSlots.id, task.slotId!));
          await recordTaskApproval(tx, task, { status: 'approved' });
        })).rejects.toMatchObject({ status: 409, message: '审批席位状态已变化，请刷新' });
        const saved = await db.query.workflowTasks.findFirst({ where: eq(workflowTasks.id, task.id) });
        expect(saved?.status).toBe('pending');
      }
      await db.transaction(async tx => {
        if (outcome === 'approved') await recordTaskApproval(tx, task, { status: outcome, actionAt: new Date() });
        else {
          const [updated] = await tx.update(workflowTasks).set({ status: outcome, actionAt: new Date() }).where(eq(workflowTasks.id, task.id)).returning();
          await recordSlotOutcome(tx, updated, outcome);
        }
        const complete = await checkNodeCompletion(tx, instance, 'review', flow, task.activationId);
        if (complete.completed) await advanceAndMaterialize({ kind: 'advanceNode', nodeKey: 'review' }, { instanceId: instance.id, initiatorId: ids[0], executor: tx, flowData: flow, formData: {}, settings: flow.settings });
      });
      await memory.command({ nodeKey: 'review', assigneeId: id, action: outcome === 'approved' ? 'approve' : 'reject' });
      await compare();
    }
  }));
  it('the simulation service executes real organization resolution without inserting runtime facts', async () => runWithCurrentUser({ userId: ids[0], username: 'runtime-parity', roles: ['super_admin'], tenantId: null }, async () => {
    const flow: WorkflowFlowData = {
      nodes: [
        { id:'start',position:{x:0,y:0},data:{key:'start',type:'start',label:'发起'} },
        { id:'review',position:{x:0,y:0},data:{key:'review',type:'approve',label:'审批',assigneeType:'user',assigneeIds:[ids[1]]} },
        { id:'end',position:{x:0,y:0},data:{key:'end',type:'end',label:'结束'} },
      ], edges:[{id:'a',source:'start',target:'review'},{id:'b',source:'review',target:'end'}],
    };
    const count = () => Promise.all([db.$count(workflowInstances), db.$count(workflowTasks), db.$count(workflowTokens), db.$count(ruleExecutions)]);
    const before = await count();
    const started = await simulateWorkflow({flowData:flow,options:{now:0,seed:1}});
    expect(started.result).toBe('waiting');
    const task=started.runtime!.tasks[0];
    const finished=await simulateWorkflow({flowData:flow,options:{now:0,seed:1},decisions:[{nodeKey:'review',taskId:task.id,action:'approve'}]});
    expect(finished.result).toBe('finished');expect(finished.runtime?.commandCount).toBe(1);
    expect(await count()).toEqual(before);
  }));
});
