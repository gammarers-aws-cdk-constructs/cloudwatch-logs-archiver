import {
  exportTaskWait,
  ExportTaskWait,
  hasExportTaskWaitBudget,
  isExportTaskFailed,
  isExportTaskFinished,
  shouldWaitForExportTask,
} from '../../src/funcs/core/export-task-status';

describe('export task status', () => {
  it.each([
    {
      name: 'completed',
      status: 'COMPLETED',
      finished: true,
      failed: false,
      shouldWait: false,
      wait: ExportTaskWait.PENDING,
    },
    {
      name: 'cancelled',
      status: 'CANCELLED',
      finished: true,
      failed: false,
      shouldWait: false,
      wait: ExportTaskWait.PENDING,
    },
    {
      name: 'pending cancel',
      status: 'PENDING_CANCEL',
      finished: true,
      failed: false,
      shouldWait: false,
      wait: ExportTaskWait.PENDING,
    },
    {
      name: 'failed',
      status: 'FAILED',
      finished: false,
      failed: true,
      shouldWait: false,
      wait: ExportTaskWait.PENDING,
    },
    {
      name: 'running',
      status: 'RUNNING',
      finished: false,
      failed: false,
      shouldWait: true,
      wait: ExportTaskWait.RUNNING,
    },
    {
      name: 'pending',
      status: 'PENDING',
      finished: false,
      failed: false,
      shouldWait: true,
      wait: ExportTaskWait.PENDING,
    },
    {
      name: 'unknown status',
      status: 'UNKNOWN',
      finished: false,
      failed: false,
      shouldWait: true,
      wait: ExportTaskWait.PENDING,
    },
  ])('$name', ({ status, finished, failed, shouldWait, wait }) => {
    expect(isExportTaskFinished(status)).toBe(finished);
    expect(isExportTaskFailed(status)).toBe(failed);
    expect(shouldWaitForExportTask(status)).toBe(shouldWait);
    expect(exportTaskWait(status)).toBe(wait);
  });
});

describe('hasExportTaskWaitBudget', () => {
  it.each([
    { name: 'unused budget', waitedSeconds: 0, maxWaitSeconds: 7200, expected: true },
    { name: 'one second left', waitedSeconds: 7199, maxWaitSeconds: 7200, expected: true },
    { name: 'budget exhausted', waitedSeconds: 7200, maxWaitSeconds: 7200, expected: false },
    { name: 'budget exceeded', waitedSeconds: 7201, maxWaitSeconds: 7200, expected: false },
  ])('$name', ({ waitedSeconds, maxWaitSeconds, expected }) => {
    expect(hasExportTaskWaitBudget(waitedSeconds, maxWaitSeconds)).toBe(expected);
  });
});
