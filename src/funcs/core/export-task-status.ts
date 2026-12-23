/** CreateExportTask status codes used while waiting for an export to finish. */
export const EXPORT_TASK_STATUS = Object.freeze({
  COMPLETED: 'COMPLETED',
  CANCELLED: 'CANCELLED',
  PENDING_CANCEL: 'PENDING_CANCEL',
  FAILED: 'FAILED',
  RUNNING: 'RUNNING',
  PENDING: 'PENDING',
} as const);

const FINISHED_EXPORT_TASK_STATUSES = Object.freeze([
  EXPORT_TASK_STATUS.COMPLETED,
  EXPORT_TASK_STATUS.CANCELLED,
  EXPORT_TASK_STATUS.PENDING_CANCEL,
] as const);

const FINISHED_EXPORT_TASK_STATUS_SET = new Set<string>(FINISHED_EXPORT_TASK_STATUSES);

/**
 * Which durable wait to use while an export task is not finished and has not failed.
 * `running` is the longer wait. Every other non-terminal status uses `pending`.
 */
export const ExportTaskWait = Object.freeze({
  RUNNING: 'running',
  PENDING: 'pending',
} as const);

/** Durable wait selected for the current export task status. */
export type ExportTaskWait = typeof ExportTaskWait[keyof typeof ExportTaskWait];

/**
 * Whether DescribeExportTasks reported a status that ends the wait.
 * `COMPLETED`, `CANCELLED`, and `PENDING_CANCEL` all stop the wait.
 *
 * @param status - `ExportTaskStatus.code`, or the fallback used when the API omits it.
 * @returns `true` when the handler should stop waiting and treat the export as done.
 */
export const isExportTaskFinished = (status: string): boolean =>
  FINISHED_EXPORT_TASK_STATUS_SET.has(status);

/**
 * Whether DescribeExportTasks reported `FAILED`.
 *
 * @param status - `ExportTaskStatus.code`, or the fallback used when the API omits it.
 * @returns `true` when the handler should stop waiting and treat the export as failed.
 */
export const isExportTaskFailed = (status: string): boolean => status === EXPORT_TASK_STATUS.FAILED;

/**
 * Whether the handler should wait and describe the export task again.
 *
 * @param status - `ExportTaskStatus.code`, or the fallback used when the API omits it.
 * @returns `true` for `RUNNING`, `PENDING`, and any unknown status.
 */
export const shouldWaitForExportTask = (status: string): boolean =>
  !isExportTaskFinished(status) && !isExportTaskFailed(status);

/**
 * Whether the export-task wait still has unused seconds in its budget.
 *
 * @param waitedSeconds - Seconds already spent in durable waits for this task.
 * @param maxWaitSeconds - Budget for one task, in seconds.
 * @returns `true` when another wait may start.
 */
export const hasExportTaskWaitBudget = (
  waitedSeconds: number,
  maxWaitSeconds: number,
): boolean => waitedSeconds < maxWaitSeconds;

/**
 * Selects the wait used before the next DescribeExportTasks call.
 *
 * @param status - `ExportTaskStatus.code`, or the fallback used when the API omits it.
 * @returns `running` only for `RUNNING`. Every other status uses `pending`.
 */
export const exportTaskWait = (status: string): ExportTaskWait => {
  if (status === EXPORT_TASK_STATUS.RUNNING) {
    return ExportTaskWait.RUNNING;
  }
  return ExportTaskWait.PENDING;
};
