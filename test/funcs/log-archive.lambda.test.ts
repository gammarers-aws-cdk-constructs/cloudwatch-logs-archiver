import {
  CreateExportTaskCommand,
  DescribeExportTasksCommand,
  LimitExceededException,
} from '@aws-sdk/client-cloudwatch-logs';
import { GetResourcesCommand } from '@aws-sdk/client-resource-groups-tagging-api';
import 'aws-sdk-client-mock-jest';
import {
  childOperationNames,
  cwLogsMock,
  DEFAULT_STEP_ATTEMPTS,
  expectConstructedClientTimeouts,
  expectExportFailureLog,
  getFailedErrorMessage,
  getSucceededPayload,
  invokeHandler,
  mockCompletedExport,
  operationNames,
  pinNow,
  registerLogArchiveLambdaHarness,
  runner,
  SCHEDULE_EVENT,
  spyExportFailureLog,
  taggingMock,
} from './log-archive.lambda-harness';
import * as exportWindow from '../../src/funcs/core/export-window';

jest.mock('../../src/settings/consts', () => ({
  ...jest.requireActual('../../src/settings/consts'),
  // Production budget is 2 hours (720 RUNNING waits). Tests exhaust a 20-second budget instead.
  EXPORT_TASK_WAIT_MAX_SECONDS: 20,
}));

describe('log archive lambda', () => {
  registerLogArchiveLambdaHarness();

  it('should resolve log groups by tag, call CreateExportTask, and return ExportedCount', async () => {
    mockCompletedExport(['example/log-group']);

    const result = await invokeHandler(SCHEDULE_EVENT);

    expect(getSucceededPayload(result)).toStrictEqual({ ExportedCount: 1 });
    expect(operationNames(result)).toEqual([
      'get-resources',
      'export-log-groups',
      'map-item-0',
      'export-0-day-0-create-0',
      'export-0-day-0-describe',
    ]);
    expect(childOperationNames(result, 'export-log-groups')).toEqual(['map-item-0']);
    expect(childOperationNames(result, 'map-item-0')).toEqual([
      'export-0-day-0-create-0',
      'export-0-day-0-describe',
    ]);
    expect(cwLogsMock).toHaveReceivedCommandTimes(CreateExportTaskCommand, 1);
    expect(cwLogsMock).toHaveReceivedCommandWith(CreateExportTaskCommand, {
      destination: 'example-log-archive-bucket',
      logGroupName: 'example/log-group',
    });
    await expectConstructedClientTimeouts();
  });

  it.each([
    {
      name: 'month boundary',
      nowIso: '2026-03-01T00:00:00.000Z',
      fromIso: '2026-02-28T00:00:00.000Z',
      toIso: '2026-02-28T23:59:59.999Z',
      destinationPrefix: 'example-log-group/2026/02/28/',
    },
    {
      name: 'year boundary',
      nowIso: '2026-01-01T13:01:00.000Z',
      fromIso: '2025-12-31T00:00:00.000Z',
      toIso: '2025-12-31T23:59:59.999Z',
      destinationPrefix: 'example-log-group/2025/12/31/',
    },
    {
      name: 'leap day previous',
      nowIso: '2024-03-01T08:00:00.000Z',
      fromIso: '2024-02-29T00:00:00.000Z',
      toIso: '2024-02-29T23:59:59.999Z',
      destinationPrefix: 'example-log-group/2024/02/29/',
    },
  ])('exports the previous UTC day window ($name)', async ({
    nowIso,
    fromIso,
    toIso,
    destinationPrefix,
  }) => {
    pinNow(nowIso);
    expect(Date.now()).toBe(Date.parse(nowIso));
    expect(new Date(nowIso).toISOString()).toBe(nowIso);
    mockCompletedExport(['example/log-group']);

    const result = await invokeHandler(SCHEDULE_EVENT);

    expect(getSucceededPayload(result)).toStrictEqual({ ExportedCount: 1 });
    expect(cwLogsMock).toHaveReceivedNthSpecificCommandWith(1, CreateExportTaskCommand, {
      destination: 'example-log-archive-bucket',
      logGroupName: 'example/log-group',
      from: Date.parse(fromIso),
      to: Date.parse(toIso),
      destinationPrefix,
    });
  });

  it('exports each UTC day oldest first when Params.Export sets the window and prefix', async () => {
    pinNow('2026-03-01T13:01:00.000Z');
    mockCompletedExport(['example/log-group']);

    const result = await invokeHandler({
      Params: {
        TagKey: 'DailyLogExport',
        TagValues: ['Yes'],
        Export: {
          EndOffsetDays: 2,
          SpanDays: 2,
          DestinationPrefixTemplate: '{yyyy}/{mm}/{dd}/{logGroup}/',
        },
      },
    });

    expect(getSucceededPayload(result)).toStrictEqual({ ExportedCount: 1 });
    expect(operationNames(result)).toEqual([
      'get-resources',
      'export-log-groups',
      'map-item-0',
      'export-0-day-0-create-0',
      'export-0-day-0-describe',
      'export-0-day-1-create-0',
      'export-0-day-1-describe',
    ]);
    expect(cwLogsMock).toHaveReceivedCommandTimes(CreateExportTaskCommand, 2);
    expect(cwLogsMock).toHaveReceivedNthSpecificCommandWith(1, CreateExportTaskCommand, {
      destination: 'example-log-archive-bucket',
      logGroupName: 'example/log-group',
      from: Date.parse('2026-02-26T00:00:00.000Z'),
      to: Date.parse('2026-02-26T23:59:59.999Z'),
      destinationPrefix: '2026/02/26/example-log-group/',
    });
    expect(cwLogsMock).toHaveReceivedNthSpecificCommandWith(2, CreateExportTaskCommand, {
      destination: 'example-log-archive-bucket',
      logGroupName: 'example/log-group',
      from: Date.parse('2026-02-27T00:00:00.000Z'),
      to: Date.parse('2026-02-27T23:59:59.999Z'),
      destinationPrefix: '2026/02/27/example-log-group/',
    });
  });

  it('returns FAILED when Params.Export.SpanDays is above 31', async () => {
    const errorSpy = spyExportFailureLog();

    const result = await invokeHandler({
      Params: {
        TagKey: 'DailyLogExport',
        TagValues: ['Yes'],
        Export: { SpanDays: 32 },
      },
    });

    expect(getFailedErrorMessage(result)).toContain('SpanDays');
    expect(cwLogsMock).not.toHaveReceivedCommand(CreateExportTaskCommand);
    expectExportFailureLog(errorSpy, {
      tagKey: 'DailyLogExport',
      logGroupNames: undefined,
      errorMessage: getFailedErrorMessage(result),
    });
    errorSpy.mockRestore();
  });

  it('retries CreateExportTask once when DescribeExportTasks returns FAILED', async () => {
    mockCompletedExport(['example/log-group']);
    cwLogsMock.on(DescribeExportTasksCommand)
      .resolvesOnce({ exportTasks: [{ status: { code: 'FAILED' } }] })
      .resolvesOnce({ exportTasks: [{ status: { code: 'COMPLETED' } }] });

    const result = await invokeHandler(SCHEDULE_EVENT);

    expect(getSucceededPayload(result)).toStrictEqual({ ExportedCount: 1 });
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
    expect(runner.getOperation('export-0-day-0-retry-wait')?.getWaitDetails()?.waitSeconds).toBe(3);
    expect(cwLogsMock).toHaveReceivedCommandTimes(CreateExportTaskCommand, 2);
    expect(cwLogsMock).toHaveReceivedCommandTimes(DescribeExportTasksCommand, 2);
  });

  it('returns FAILED when export remains FAILED after one retry', async () => {
    mockCompletedExport(['example/log-group']);
    cwLogsMock.on(DescribeExportTasksCommand).resolves({
      exportTasks: [{ status: { code: 'FAILED' } }],
    });
    const errorSpy = spyExportFailureLog();

    const result = await invokeHandler(SCHEDULE_EVENT);

    expect(getFailedErrorMessage(result)).toBe('Export failed for 1 of 1 log group(s): example/log-group');
    expectExportFailureLog(errorSpy, {
      tagKey: 'DailyLogExport',
      logGroupNames: ['example/log-group'],
      errorMessage: 'Export failed for 1 of 1 log group(s): example/log-group',
    });
    errorSpy.mockRestore();
  });

  it('follows Resource Groups Tagging API pagination and exports every page', async () => {
    taggingMock.on(GetResourcesCommand)
      .resolvesOnce({
        ResourceTagMappingList: [{ ResourceARN: 'arn:aws:logs:us-east-1:123456789012:log-group:group-a' }],
        PaginationToken: 'page-2',
      })
      .resolvesOnce({
        ResourceTagMappingList: [{ ResourceARN: 'arn:aws:logs:us-east-1:123456789012:log-group:group-b' }],
      });
    cwLogsMock.on(CreateExportTaskCommand).resolves({ taskId: 'task-1' });
    cwLogsMock.on(DescribeExportTasksCommand).resolves({
      exportTasks: [{ status: { code: 'COMPLETED' } }],
    });

    const result = await invokeHandler(SCHEDULE_EVENT);

    expect(getSucceededPayload(result)).toStrictEqual({ ExportedCount: 2 });
    expect(operationNames(result)).toEqual([
      'get-resources',
      'export-log-groups',
      'map-item-0',
      'export-0-day-0-create-0',
      'export-0-day-0-describe',
      'map-item-1',
      'export-1-day-0-create-0',
      'export-1-day-0-describe',
    ]);
    expect(taggingMock).toHaveReceivedCommandTimes(GetResourcesCommand, 2);
    expect(taggingMock).toHaveReceivedNthSpecificCommandWith(1, GetResourcesCommand, {
      ResourceTypeFilters: ['logs:log-group'],
      TagFilters: [{ Key: 'DailyLogExport', Values: ['Yes'] }],
    });
    expect(taggingMock).toHaveReceivedNthSpecificCommandWith(2, GetResourcesCommand, {
      PaginationToken: 'page-2',
    });
    expect(cwLogsMock).toHaveReceivedNthSpecificCommandWith(1, CreateExportTaskCommand, {
      logGroupName: 'group-a',
    });
    expect(cwLogsMock).toHaveReceivedNthSpecificCommandWith(2, CreateExportTaskCommand, {
      logGroupName: 'group-b',
    });
  });

  it('retries CreateExportTask when LimitExceededException has no message', async () => {
    mockCompletedExport(['example/log-group']);
    const limitExceeded = new Error('');
    limitExceeded.name = 'LimitExceededException';
    cwLogsMock.on(CreateExportTaskCommand)
      .rejectsOnce(limitExceeded)
      .resolvesOnce({ taskId: 'cda45419-90ea-4db5-9833-aade86253e66' });

    const result = await invokeHandler(SCHEDULE_EVENT);

    expect(getSucceededPayload(result)).toStrictEqual({ ExportedCount: 1 });
    expect(cwLogsMock).toHaveReceivedCommandTimes(CreateExportTaskCommand, 2);
  });

  it('fails the create step when CreateExportTask omits taskId', async () => {
    mockCompletedExport(['example/log-group']);
    cwLogsMock.on(CreateExportTaskCommand).resolves({});
    const errorSpy = spyExportFailureLog();

    const result = await invokeHandler(SCHEDULE_EVENT);

    expect(getFailedErrorMessage(result)).toBe('Export failed for 1 of 1 log group(s): example/log-group');
    expect(cwLogsMock).toHaveReceivedCommandTimes(CreateExportTaskCommand, DEFAULT_STEP_ATTEMPTS);
    expect(cwLogsMock).not.toHaveReceivedCommand(DescribeExportTasksCommand);
    expectExportFailureLog(errorSpy, {
      tagKey: 'DailyLogExport',
      logGroupNames: ['example/log-group'],
      errorMessage: 'Export failed for 1 of 1 log group(s): example/log-group',
    });
    errorSpy.mockRestore();
  });

  it('fails the create step when CreateExportTask throws a non-limit error', async () => {
    mockCompletedExport(['example/log-group']);
    cwLogsMock.on(CreateExportTaskCommand).rejects(new Error('access denied'));
    const errorSpy = spyExportFailureLog();

    const result = await invokeHandler(SCHEDULE_EVENT);

    expect(getFailedErrorMessage(result)).toBe('Export failed for 1 of 1 log group(s): example/log-group');
    expect(cwLogsMock).toHaveReceivedCommand(CreateExportTaskCommand);
    expect(cwLogsMock).not.toHaveReceivedCommand(DescribeExportTasksCommand);
    expectExportFailureLog(errorSpy, {
      tagKey: 'DailyLogExport',
      logGroupNames: ['example/log-group'],
      errorMessage: 'Export failed for 1 of 1 log group(s): example/log-group',
    });
    errorSpy.mockRestore();
  });

  it('waits while the export task is RUNNING and then completes', async () => {
    mockCompletedExport(['example/log-group']);
    cwLogsMock.on(DescribeExportTasksCommand)
      .resolvesOnce({ exportTasks: [{ status: { code: 'RUNNING' } }] })
      .resolvesOnce({ exportTasks: [{}] })
      .resolvesOnce({ exportTasks: [{ status: { code: 'COMPLETED' } }] });

    const result = await invokeHandler(SCHEDULE_EVENT);

    expect(getSucceededPayload(result)).toStrictEqual({ ExportedCount: 1 });
    expect(operationNames(result)).toEqual([
      'get-resources',
      'export-log-groups',
      'map-item-0',
      'export-0-day-0-create-0',
      'export-0-day-0-describe',
      'export-0-day-0-running-wait',
      'export-0-day-0-describe-1',
      'export-0-day-0-pending-wait',
      'export-0-day-0-describe-2',
    ]);
    expect(runner.getOperation('export-0-day-0-running-wait')?.getWaitDetails()?.waitSeconds).toBe(10);
    expect(runner.getOperation('export-0-day-0-pending-wait')?.getWaitDetails()?.waitSeconds).toBe(3);
    expect(cwLogsMock).toHaveReceivedCommandTimes(DescribeExportTasksCommand, 3);
  });

  it('fails when the export task stays RUNNING past the wait budget', async () => {
    mockCompletedExport(['example/log-group']);
    cwLogsMock.on(DescribeExportTasksCommand).resolves({
      exportTasks: [{ status: { code: 'RUNNING' } }],
    });
    const errorSpy = spyExportFailureLog();

    const result = await invokeHandler(SCHEDULE_EVENT);

    expect(getFailedErrorMessage(result)).toBe('Export failed for 1 of 1 log group(s): example/log-group');
    expect(operationNames(result)).toEqual([
      'get-resources',
      'export-log-groups',
      'map-item-0',
      'export-0-day-0-create-0',
      'export-0-day-0-describe',
      'export-0-day-0-running-wait',
      'export-0-day-0-describe-1',
      'export-0-day-0-running-wait-1',
      'export-0-day-0-describe-2',
    ]);
    expect(cwLogsMock).toHaveReceivedCommandTimes(CreateExportTaskCommand, 1);
    expectExportFailureLog(errorSpy, {
      tagKey: 'DailyLogExport',
      logGroupNames: ['example/log-group'],
      errorMessage: 'Export failed for 1 of 1 log group(s): example/log-group',
    });
    errorSpy.mockRestore();
  });

  it('returns FAILED when an export window is missing', async () => {
    // Spying a named export requires the module object; listUtcExportWindows is replaced for this case.
    const spy = jest.spyOn(exportWindow, 'listUtcExportWindows').mockReturnValue([undefined as never]);
    mockCompletedExport(['example/log-group']);
    const errorSpy = spyExportFailureLog();

    const result = await invokeHandler(SCHEDULE_EVENT);
    spy.mockRestore();

    expect(getFailedErrorMessage(result)).toBe('Export failed for 1 of 1 log group(s): example/log-group');
    expect(cwLogsMock).not.toHaveReceivedCommand(CreateExportTaskCommand);
    expectExportFailureLog(errorSpy, {
      tagKey: 'DailyLogExport',
      logGroupNames: ['example/log-group'],
      errorMessage: 'Export failed for 1 of 1 log group(s): example/log-group',
    });
    errorSpy.mockRestore();
  });

  it('waits and retries CreateExportTask after LimitExceededException', async () => {
    mockCompletedExport(['example/log-group']);
    cwLogsMock.on(CreateExportTaskCommand)
      .rejectsOnce(new LimitExceededException({ message: 'Resource limit exceeded.', $metadata: {} }))
      .resolvesOnce({ taskId: 'cda45419-90ea-4db5-9833-aade86253e66' });

    const result = await invokeHandler(SCHEDULE_EVENT);

    expect(getSucceededPayload(result)).toStrictEqual({ ExportedCount: 1 });
    expect(operationNames(result)).toEqual([
      'get-resources',
      'export-log-groups',
      'map-item-0',
      'export-0-day-0-create-0',
      'export-0-day-0-limit-exceeded-wait-0',
      'export-0-day-0-create-1',
      'export-0-day-0-describe',
    ]);
    expect(runner.getOperation('export-0-day-0-limit-exceeded-wait-0')?.getWaitDetails()?.waitSeconds).toBe(30);
    expect(cwLogsMock).toHaveReceivedCommandTimes(CreateExportTaskCommand, 2);
    expect(cwLogsMock).toHaveReceivedCommandTimes(DescribeExportTasksCommand, 1);
  });
});
