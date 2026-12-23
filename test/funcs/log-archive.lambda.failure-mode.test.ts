import { CreateExportTaskCommand, DescribeExportTasksCommand } from '@aws-sdk/client-cloudwatch-logs';
import 'aws-sdk-client-mock-jest';
import {
  childOperationNames,
  cwLogsMock,
  expectExportFailureLog,
  getFailedErrorMessage,
  invokeHandler,
  mockCompletedExport,
  operationNames,
  registerLogArchiveLambdaHarness,
  SCHEDULE_EVENT,
  spyExportFailureLog,
} from './log-archive.lambda-harness';

describe('log archive lambda failure mode', () => {
  registerLogArchiveLambdaHarness();

  /** group-a stays FAILED after its one retry; the other groups complete. */
  const mockFirstGroupFailure = (): void => {
    mockCompletedExport(['group-a', 'group-b', 'group-c']);
    cwLogsMock.on(CreateExportTaskCommand, { logGroupName: 'group-a' }).resolves({ taskId: 'failed-task' });
    cwLogsMock.on(DescribeExportTasksCommand, { taskId: 'failed-task' }).resolves({
      exportTasks: [{ status: { code: 'FAILED' } }],
    });
  };

  it.each([
    { name: 'FailureMode is omitted', exportInput: undefined },
    { name: 'FailureMode is FAIL_FAST', exportInput: { FailureMode: 'FAIL_FAST' } },
  ])('stops at the first failed log group when $name', async ({ exportInput }) => {
    mockFirstGroupFailure();
    const errorSpy = spyExportFailureLog();

    const result = await invokeHandler({
      Params: { ...SCHEDULE_EVENT.Params, ...(exportInput === undefined ? {} : { Export: exportInput }) },
    });

    expect(getFailedErrorMessage(result)).toBe('Export failed for 1 of 3 log group(s); 2 not attempted: group-a');
    expect(operationNames(result)).toEqual([
      'get-resources',
      'export-log-groups',
      'map-item-0',
      'export-0-day-0-create-0',
      'export-0-day-0-describe',
      'export-0-day-0-retry-wait',
      'export-0-day-0-retry-create-0',
      'export-0-day-0-retry-describe',
    ]);
    expect(childOperationNames(result, 'export-log-groups')).toEqual(['map-item-0']);
    expect(cwLogsMock).toHaveReceivedCommandTimes(CreateExportTaskCommand, 2);
    expect(cwLogsMock).toHaveReceivedNthSpecificCommandWith(1, CreateExportTaskCommand, { logGroupName: 'group-a' });
    expect(cwLogsMock).toHaveReceivedNthSpecificCommandWith(2, CreateExportTaskCommand, { logGroupName: 'group-a' });
    expectExportFailureLog(errorSpy, {
      tagKey: 'DailyLogExport',
      logGroupNames: ['group-a', 'group-b', 'group-c'],
      errorMessage: 'Export failed for 1 of 3 log group(s); 2 not attempted: group-a',
    });
    errorSpy.mockRestore();
  });

  it('exports the remaining log groups and then fails when FailureMode is CONTINUE', async () => {
    mockFirstGroupFailure();
    const logged: unknown[] = [];
    const logSpy = jest.spyOn(console, 'log').mockImplementation((value: unknown) => {
      logged.push(value);
    });
    const errorSpy = spyExportFailureLog();

    const result = await invokeHandler({
      Params: { ...SCHEDULE_EVENT.Params, Export: { FailureMode: 'CONTINUE' } },
    });
    logSpy.mockRestore();

    expect(getFailedErrorMessage(result)).toBe('Export failed for 1 of 3 log group(s): group-a');
    expect(operationNames(result)).toEqual([
      'get-resources',
      'export-log-groups',
      'map-item-0',
      'export-0-day-0-create-0',
      'export-0-day-0-describe',
      'export-0-day-0-retry-wait',
      'export-0-day-0-retry-create-0',
      'export-0-day-0-retry-describe',
      'map-item-1',
      'export-1-day-0-create-0',
      'export-1-day-0-describe',
      'map-item-2',
      'export-2-day-0-create-0',
      'export-2-day-0-describe',
    ]);
    expect(childOperationNames(result, 'export-log-groups')).toEqual([
      'map-item-0',
      'map-item-1',
      'map-item-2',
    ]);
    expect(cwLogsMock).toHaveReceivedCommandTimes(CreateExportTaskCommand, 4);
    expect(cwLogsMock).toHaveReceivedNthSpecificCommandWith(1, CreateExportTaskCommand, { logGroupName: 'group-a' });
    expect(cwLogsMock).toHaveReceivedNthSpecificCommandWith(2, CreateExportTaskCommand, { logGroupName: 'group-a' });
    expect(cwLogsMock).toHaveReceivedNthSpecificCommandWith(3, CreateExportTaskCommand, { logGroupName: 'group-b' });
    expect(cwLogsMock).toHaveReceivedNthSpecificCommandWith(4, CreateExportTaskCommand, { logGroupName: 'group-c' });
    expect(logged).toContainEqual({ exportedCount: 2, functionName: 'unknown' });
    expectExportFailureLog(errorSpy, {
      tagKey: 'DailyLogExport',
      logGroupNames: ['group-a', 'group-b', 'group-c'],
      errorMessage: 'Export failed for 1 of 3 log group(s): group-a',
    });
    errorSpy.mockRestore();
  });

  it('returns FAILED without exporting when FailureMode is unknown', async () => {
    mockCompletedExport(['group-a']);
    const errorSpy = spyExportFailureLog();

    const result = await invokeHandler({
      Params: { ...SCHEDULE_EVENT.Params, Export: { FailureMode: 'IGNORE' } },
    });

    expect(getFailedErrorMessage(result)).toBe('Params.Export.FailureMode must be one of FAIL_FAST, CONTINUE.');
    expect(cwLogsMock).not.toHaveReceivedCommand(CreateExportTaskCommand);
    expectExportFailureLog(errorSpy, {
      tagKey: 'DailyLogExport',
      logGroupNames: undefined,
      errorMessage: 'Params.Export.FailureMode must be one of FAIL_FAST, CONTINUE.',
    });
    errorSpy.mockRestore();
  });
});
