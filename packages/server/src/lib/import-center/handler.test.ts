import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbTransaction } from '../../db/types';
import type { TaskHandlerRegistration, TaskItemReport, TaskRunContext } from '../task-center/types';
import { registerImportTaskHandler } from './handler';
import { IMPORT_PREVIEW_TASK_TYPE, IMPORT_TASK_TYPE } from './types';

const state = vi.hoisted(() => ({ register: vi.fn(), rows: vi.fn(), receipts: vi.fn(), insertRow: vi.fn() }));
vi.mock('../task-center', () => ({ registerTaskHandler: state.register, TaskNonRetryableError: Error }));
vi.mock('../db-errors', () => ({ getPgErrorCode: () => undefined, isPgUniqueViolation: () => false }));
vi.mock('../../services/files/files.service', () => ({ readGeneratedManagedFile: async () => ({ stream: 'csv' }), saveGeneratedManagedFile: vi.fn() }));
vi.mock('../../services/files/file-gc.service', () => ({ releaseManagedFiles: vi.fn(), retainManagedFiles: vi.fn() }));
vi.mock('../../db', () => ({ db: { select: () => ({ from: () => ({ where: state.receipts }) }) },
  withDbExecutor: (_: unknown, fn: () => unknown) => fn() }));
vi.mock('./authorization', () => ({ withImportAuthorization: (_: unknown, run: () => unknown) => run() }));
vi.mock('./parser', () => ({ parseImportWorkbook: state.rows }));
vi.mock('./registry', () => ({ getImportDefinition: () => ({ columns: [{ key: 'value' }], prepare: async () => ({}),
  parseRow: (cells: { value: string }) => cells.value, duplicateKey: (value: string) => value, insertRow: state.insertRow }) }));

function context(checkpoint: TaskRunContext['checkpoint'] = null) {
  const set = vi.fn(() => ({ where: async () => [] }));
  const tx = { update: () => ({ set }) } as unknown as DbTransaction;
  const payload: TaskRunContext['payload'] = { entity: 'test', fileId: 'fixture' };
  const ctx = { taskId: 1, tenantId: null, payload, dispatchToken: 'test', checkpoint,
    attempt: checkpoint ? 2 : 1, signal: new AbortController().signal, progress: vi.fn(async () => ({ cancelRequested: false })),
    reportItems: vi.fn(async (_items: TaskItemReport[]) => {}), isCancelRequested: async () => false,
    transaction: <T>(run: (executor: DbTransaction) => Promise<T>) => run(tx),
  } satisfies TaskRunContext;
  return { ctx, set };
}

function handler(type: string) {
  const registrations = state.register.mock.calls.map(([row]) => row as TaskHandlerRegistration);
  return registrations.find(row => row.taskType === type)!;
}

beforeEach(() => {
  vi.clearAllMocks();
  state.receipts.mockResolvedValue([]);
  registerImportTaskHandler();
});

describe('import receipt journal', () => {
  it('stores a bounded preview batch while keeping the checkpoint independent of the number of keys', async () => {
    state.rows.mockResolvedValue(Array.from({ length: 260 }, (_, i) => ({ rowNum: i + 2, cells: { value: String(i) } })));
    const { ctx, set } = context();
    const preview = handler(IMPORT_PREVIEW_TASK_TYPE);
    expect(preview.lane).toBe('batch');
    await expect(preview.run(ctx)).resolves.toMatchObject({ succeeded: 260, failed: 0 });
    expect(ctx.reportItems.mock.calls.map(([items]) => items.length)).toEqual([128, 128, 4]);
    expect(ctx.reportItems.mock.calls[0][0][0].data).toEqual({ importDuplicateKeys: ['0'] });
    expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ checkpoint: {
      processed: 260, succeeded: 260, failed: 0, skipped: 0, managedErrorFileIds: [],
    } }));
    expect(state.insertRow).not.toHaveBeenCalled();
  });

  it('restores prior keys and writes only unprocessed non-duplicate rows after a resume', async () => {
    state.rows.mockResolvedValue(['a', 'a', 'b'].map((value, i) => ({ rowNum: i + 2, cells: { value } })));
    state.receipts.mockResolvedValue([{ key: 'row-2', status: 'success', data: { importDuplicateKeys: ['a'] } }]);
    const { ctx } = context({ processed: 1, succeeded: 1, failed: 0 });
    ctx.payload.duplicateMode = 'skip';
    await expect(handler(IMPORT_TASK_TYPE).run(ctx)).resolves.toMatchObject({ succeeded: 2, skipped: 1, failed: 0 });
    expect(state.insertRow).toHaveBeenCalledExactlyOnceWith('b', {});
    expect(ctx.reportItems.mock.calls[0][0].map(item => [item.key, item.status])).toEqual([['row-3', 'skipped'], ['row-4', 'success']]);
  });
});
