import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbTransaction } from '../../db/types';
import type { AsyncTaskRow } from '../../db/schema';
import type { TaskHandlerRegistration, TaskItemReport, TaskRunContext } from '../task-center/types';
import { HTTPException } from 'hono/http-exception';
import { registerImportTaskHandler } from './handler';
import { IMPORT_PREVIEW_TASK_TYPE, IMPORT_TASK_TYPE } from './types';

const state = vi.hoisted(() => ({
  register: vi.fn(),
  rows: vi.fn(),
  receipts: vi.fn(),
  insertRow: vi.fn(),
  insertRows: vi.fn(),
  batched: false,
  finalize: vi.fn(),
  retain: vi.fn(),
  release: vi.fn(),
}));
vi.mock('../task-center', () => ({ registerTaskHandler: state.register, TaskNonRetryableError: Error }));
vi.mock('../db-errors', () => ({ getPgErrorCode: () => undefined, isPgUniqueViolation: () => false }));
vi.mock('../../services/files/files.service', () => ({
  readGeneratedManagedFile: async () => ({ stream: 'csv' }),
  saveGeneratedManagedFile: async () => ({ id: 'error-file' }),
}));
vi.mock('../../services/files/file-gc.service', () => ({
  releaseManagedFiles: state.release,
  retainManagedFiles: state.retain,
}));
vi.mock('../context', () => ({ currentUser: () => ({ userId: 1 }) }));
vi.mock('../../db', () => ({
  db: { select: () => ({ from: () => ({ where: state.receipts }) }) },
  withDbExecutor: (_: unknown, fn: () => unknown) => fn(),
}));
vi.mock('./authorization', () => ({ withImportAuthorization: (_: unknown, run: () => unknown) => run() }));
vi.mock('./parser', () => ({ parseImportWorkbook: state.rows }));
vi.mock('./registry', () => ({
  getImportDefinition: () => ({
    columns: [{ key: 'value', header: 'Value' }],
    prepare: async () => ({}),
    parseRow: (cells: { value: string }) => cells.value,
    duplicateKey: (value: string) => value,
    insertRow: state.insertRow,
    insertRows: state.batched ? state.insertRows : undefined,
    finalize: state.finalize,
  }),
}));

function context(checkpoint: TaskRunContext['checkpoint'] = null) {
  const set = vi.fn(() => ({ where: async () => [] }));
  const tx = { update: () => ({ set }) } as unknown as DbTransaction;
  const payload: TaskRunContext['payload'] = { entity: 'test', fileId: 'fixture' };
  const ctx = {
    taskId: 1,
    tenantId: null,
    payload,
    dispatchToken: 'test',
    checkpoint,
    attempt: checkpoint ? 2 : 1,
    signal: new AbortController().signal,
    progress: vi.fn(async () => ({ cancelRequested: false })),
    reportItems: vi.fn(async (_items: TaskItemReport[]) => {}),
    isCancelRequested: async () => false,
    transaction: <T>(run: (executor: DbTransaction) => Promise<T>) => run(tx),
  } satisfies TaskRunContext;
  return { ctx, set };
}

function handler(type: string) {
  const registrations = state.register.mock.calls.map(([row]) => row as TaskHandlerRegistration);
  return registrations.find((row) => row.taskType === type)!;
}

beforeEach(() => {
  vi.clearAllMocks();
  state.batched = false;
  state.receipts.mockResolvedValue([]);
  registerImportTaskHandler();
});

describe('import receipt journal', () => {
  it('stores a bounded preview batch while keeping the checkpoint independent of the number of keys', async () => {
    state.rows.mockResolvedValue(
      Array.from({ length: 260 }, (_, i) => ({ rowNum: i + 2, cells: { value: String(i) } })),
    );
    const { ctx, set } = context();
    const preview = handler(IMPORT_PREVIEW_TASK_TYPE);
    expect(preview.lane).toBe('batch');
    await expect(preview.run(ctx)).resolves.toMatchObject({ succeeded: 260, failed: 0 });
    expect(ctx.reportItems.mock.calls.map(([items]) => items.length)).toEqual([128, 128, 4]);
    expect(ctx.reportItems.mock.calls[0][0][0].data).toEqual({ importDuplicateKeys: ['0'] });
    expect(set).toHaveBeenLastCalledWith(
      expect.objectContaining({
        checkpoint: {
          processed: 260,
          succeeded: 260,
          failed: 0,
          skipped: 0,
          managedErrorFileIds: [],
        },
      }),
    );
    expect(state.insertRow).not.toHaveBeenCalled();
  });

  it('restores prior keys and writes only unprocessed non-duplicate rows after a resume', async () => {
    state.rows.mockResolvedValue(['a', 'a', 'b'].map((value, i) => ({ rowNum: i + 2, cells: { value } })));
    state.receipts.mockResolvedValue([{ key: 'row-2', status: 'success', data: { importDuplicateKeys: ['a'] } }]);
    const { ctx } = context({ processed: 1, succeeded: 1, failed: 0 });
    ctx.payload.duplicateMode = 'skip';
    await expect(handler(IMPORT_TASK_TYPE).run(ctx)).resolves.toMatchObject({ succeeded: 2, skipped: 1, failed: 0 });
    expect(state.insertRow).toHaveBeenCalledExactlyOnceWith('b', {});
    expect(ctx.reportItems.mock.calls[0][0].map((item) => [item.key, item.status])).toEqual([
      ['row-3', 'skipped'],
      ['row-4', 'success'],
    ]);
  });

  it('writes the successful rows, receipts and checkpoint in bounded batches', async () => {
    state.batched = true;
    state.rows.mockResolvedValue(
      Array.from({ length: 130 }, (_, i) => ({ rowNum: i + 2, cells: { value: String(i) } })),
    );
    const { ctx, set } = context();
    await expect(handler(IMPORT_TASK_TYPE).run(ctx)).resolves.toMatchObject({ succeeded: 130, failed: 0 });

    expect(state.insertRows.mock.calls.map(([rows]) => rows.length)).toEqual([128, 2]);
    expect(ctx.reportItems.mock.calls.map(([items]) => items.length)).toEqual([128, 2]);
    expect(set.mock.calls).toHaveLength(2);
    expect(state.insertRow).not.toHaveBeenCalled();
  });

  it('replays a rejected batch once and journals each row result exactly once', async () => {
    state.batched = true;
    state.rows.mockResolvedValue(['a', 'b', 'a'].map((value, i) => ({ rowNum: i + 2, cells: { value } })));
    state.insertRows.mockRejectedValueOnce(new HTTPException(409, { message: 'conflict' }));
    state.insertRow
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new HTTPException(409, { message: '已存在' }));
    const { ctx } = context();
    ctx.payload.duplicateMode = 'skip';

    await expect(handler(IMPORT_TASK_TYPE).run(ctx)).resolves.toMatchObject({ succeeded: 1, skipped: 2, failed: 0 });
    expect(state.insertRows).toHaveBeenCalledExactlyOnceWith(['a', 'b'], {});
    expect(state.insertRow.mock.calls.map(([row]) => row)).toEqual(['a', 'b']);
    expect(ctx.reportItems.mock.calls.flatMap(([items]) => items.map(({ key, status }) => [key, status]))).toEqual([
      ['row-2', 'success'],
      ['row-3', 'skipped'],
      ['row-4', 'skipped'],
    ]);
  });

  it.each(['skip', 'error'])('reports file duplicates with the %s policy', async (duplicateMode) => {
    state.rows.mockResolvedValue([2, 3].map((rowNum) => ({ rowNum, cells: { value: 'same' } })));
    const { ctx } = context();
    ctx.payload.duplicateMode = duplicateMode;
    const skip = duplicateMode === 'skip';
    await expect(handler(IMPORT_PREVIEW_TASK_TYPE).run(ctx)).resolves.toMatchObject({
      succeeded: 1,
      failed: skip ? 0 : 1,
      skipped: skip ? 1 : 0,
      errorFileId: skip ? null : 'error-file',
    });
    expect(ctx.reportItems.mock.calls[0][0].map((row) => row.status)).toEqual(['success', skip ? 'skipped' : 'failed']);
  });

  it('restores error workbook rows from the input and saved failures', async () => {
    state.rows.mockResolvedValue([{ rowNum: 2, cells: { value: 'invalid' } }]);
    state.receipts.mockResolvedValue([{ key: 'row-2', status: 'failed', message: 'invalid' }]);
    const { ctx } = context({ processed: 1, succeeded: 0, failed: 1 });
    await expect(handler(IMPORT_PREVIEW_TASK_TYPE).run(ctx)).resolves.toMatchObject({
      failed: 1,
      errorFileId: 'error-file',
    });
    expect(ctx.reportItems).not.toHaveBeenCalled();
  });

  it('propagates infrastructure write failures without recording a row error or advancing the cursor', async () => {
    state.rows.mockResolvedValue([{ rowNum: 2, cells: { value: 'item' } }]);
    state.insertRow.mockRejectedValueOnce(new HTTPException(503, { message: 'storage offline' }));
    const { ctx, set } = context();
    await expect(handler(IMPORT_TASK_TYPE).run(ctx)).rejects.toThrow('storage offline');
    expect(ctx.reportItems).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it.each([IMPORT_PREVIEW_TASK_TYPE, IMPORT_TASK_TYPE])('derives write and concurrency rules from %s', async (type) => {
    const preview = type === IMPORT_PREVIEW_TASK_TYPE;
    state.rows.mockResolvedValue([{ rowNum: 2, cells: { value: 'test' } }]);
    const { ctx } = context();
    ctx.payload.dryRun = !preview;
    const registration = handler(type);
    expect(registration.allowConcurrent).toBe(preview);
    await registration.run(ctx);
    expect(state.insertRow).toHaveBeenCalledTimes(preview ? 0 : 1);
    expect(state.finalize).toHaveBeenCalledTimes(preview ? 0 : 1);
  });

  it('retains error artifacts once and releases them with task lifecycle hooks', async () => {
    const tx = { update: () => ({ set: () => ({ where: async () => [] }) }) } as unknown as DbTransaction;
    const task = {
      id: 2,
      status: 'success',
      payload: { fileId: 'input-file' },
      checkpoint: {},
      result: { errorFileId: 'error-file' },
    } as unknown as AsyncTaskRow;
    const preview = handler(IMPORT_PREVIEW_TASK_TYPE);
    await preview.settleInTransaction!(tx, task);
    const settled = { ...task, checkpoint: { managedErrorFileIds: ['error-file'] } };
    await preview.settleInTransaction!(tx, settled);
    expect(state.retain).toHaveBeenCalledExactlyOnceWith(tx, ['error-file']);
    expect(state.release).not.toHaveBeenCalled();
    await preview.resetInTransaction!(tx, settled);
    expect(state.release).toHaveBeenLastCalledWith(tx, ['error-file']);
    await preview.cleanupInTransaction!(tx, settled);
    expect(state.release.mock.calls.slice(1).map(([, ids]) => ids)).toEqual([['input-file'], ['error-file']]);
  });
});
