import {
  LocalDurableTestRunner,
  type TestResult,
} from '@aws/durable-execution-sdk-js-testing';
import {
  CloudWatchLogsClient,
  CreateExportTaskCommand,
  DescribeExportTasksCommand,
  LimitExceededException,
} from '@aws-sdk/client-cloudwatch-logs';
import {
  GetResourcesCommand,
  ResourceGroupsTaggingAPIClient,
} from '@aws-sdk/client-resource-groups-tagging-api';
import { mockClient } from 'aws-sdk-client-mock';
import { StrictEnvValidationError } from 'strict-env-resolver';
import * as exportWindow from '../../src/funcs/core/export-window';
import { handler } from '../../src/funcs/log-archive.lambda';

jest.mock('../../src/settings/consts', () => ({
  ...jest.requireActual('../../src/settings/consts'),
  // Production budget is 2 hours (720 RUNNING waits). Tests exhaust a 20-second budget instead.
  EXPORT_TASK_WAIT_MAX_SECONDS: 20,
}));

/**
 * Scheduler / durable input shape matching EventBridge Scheduler target payload
 * (see `cloudwatch-logs-archiver` ScheduleTargetInput).
 */
type LogArchiveScheduleEvent = {
  Params: {
    TagKey: string;
    TagValues: string[];
    Export?: unknown;
  };
};

const SCHEDULE_EVENT: LogArchiveScheduleEvent = {
  Params: {
    TagKey: 'DailyLogExport',
    TagValues: ['Yes'],
  },
};

const LOG_GROUP_ARN_PREFIX = 'arn:aws:logs:us-east-1:123456789012:log-group:';

/** Default durable step attempts, including the first try. */
const DEFAULT_STEP_ATTEMPTS = 6;

describe('Lambda Function Handler testing', () => {
  const cwLogsMock = mockClient(CloudWatchLogsClient);
  const taggingMock = mockClient(ResourceGroupsTaggingAPIClient);
  const originalBucketName = process.env.BUCKET_NAME;
  const runner = new LocalDurableTestRunner<{ ExportedCount: number }>({ handlerFunction: handler });
  let skipTimeDate: DateConstructor = Date;

  const mockCompletedExport = (logGroupNames: readonly string[]): void => {
    taggingMock.on(GetResourcesCommand).resolves({
      ResourceTagMappingList: logGroupNames.map((name) => ({
        ResourceARN: `${LOG_GROUP_ARN_PREFIX}${name}`,
      })),
    });
    cwLogsMock.on(CreateExportTaskCommand).resolves({
      taskId: 'cda45419-90ea-4db5-9833-aade86253e66',
    });
    cwLogsMock.on(DescribeExportTasksCommand).resolves({
      exportTasks: [{ status: { code: 'COMPLETED' } }],
    });
  };

  /**
   * Pins `new Date()` to `iso` on the skipTime clock so export windows stay fixed.
   * Jest fake timers are not used; skipTime already installed a fake clock.
   */
  const pinNow = (iso: string): void => {
    const FrozenDate = skipTimeDate;
    const frozenMs = FrozenDate.parse(iso);
    globalThis.Date = class extends FrozenDate {
      static now(): number {
        return frozenMs;
      }

      constructor(value?: string | number | Date) {
        if (value === undefined) {
          super(frozenMs);
          return;
        }
        super(value);
      }
    } as DateConstructor;
  };

  const invokeHandler = async (event: LogArchiveScheduleEvent): Promise<TestResult<{ ExportedCount: number }>> =>
    runner.run({ payload: event });

  const getSucceededPayload = (execution: TestResult<{ ExportedCount: number }>): unknown => {
    expect(execution.getStatus()).toBe('SUCCEEDED');
    return execution.getResult();
  };

  const getFailedErrorMessage = (execution: TestResult<{ ExportedCount: number }>): string => {
    expect(execution.getStatus()).toBe('FAILED');
    return execution.getError().errorMessage ?? '';
  };

  beforeAll(async () => {
    await LocalDurableTestRunner.setupTestEnvironment({ skipTime: true });
    skipTimeDate = Date;
  });

  afterAll(async () => {
    await LocalDurableTestRunner.teardownTestEnvironment();
  });

  beforeEach(() => {
    runner.reset();
    cwLogsMock.reset();
    taggingMock.reset();
    process.env.BUCKET_NAME = 'example-log-archive-bucket';
    globalThis.Date = skipTimeDate;
  });

  afterEach(() => {
    globalThis.Date = skipTimeDate;
    if (originalBucketName === undefined) {
      delete process.env.BUCKET_NAME;
      return;
    }
    process.env.BUCKET_NAME = originalBucketName;
  });

  describe('Tag-based schedule input (Params.TagKey / Params.TagValues)', () => {
    it('should resolve log groups by tag, call CreateExportTask, and return ExportedCount', async () => {
      mockCompletedExport(['example/log-group']);

      const result = await invokeHandler(SCHEDULE_EVENT);

      expect(getSucceededPayload(result)).toStrictEqual({ ExportedCount: 1 });
      expect(cwLogsMock.commandCalls(CreateExportTaskCommand)).toHaveLength(1);
      expect(cwLogsMock.commandCalls(CreateExportTaskCommand)[0].args[0].input).toMatchObject({
        destination: 'example-log-archive-bucket',
        logGroupName: 'example/log-group',
      });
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
      mockCompletedExport(['example/log-group']);

      const result = await invokeHandler(SCHEDULE_EVENT);

      expect(getSucceededPayload(result)).toStrictEqual({ ExportedCount: 1 });
      expect(cwLogsMock.commandCalls(CreateExportTaskCommand)[0].args[0].input).toEqual({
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
      expect(cwLogsMock.commandCalls(CreateExportTaskCommand).map((call) => call.args[0].input)).toEqual([
        {
          destination: 'example-log-archive-bucket',
          logGroupName: 'example/log-group',
          from: Date.parse('2026-02-26T00:00:00.000Z'),
          to: Date.parse('2026-02-26T23:59:59.999Z'),
          destinationPrefix: '2026/02/26/example-log-group/',
        },
        {
          destination: 'example-log-archive-bucket',
          logGroupName: 'example/log-group',
          from: Date.parse('2026-02-27T00:00:00.000Z'),
          to: Date.parse('2026-02-27T23:59:59.999Z'),
          destinationPrefix: '2026/02/27/example-log-group/',
        },
      ]);
    });

    it('returns FAILED when Params.Export.SpanDays is above 31', async () => {
      const result = await invokeHandler({
        Params: {
          TagKey: 'DailyLogExport',
          TagValues: ['Yes'],
          Export: { SpanDays: 32 },
        },
      });

      expect(getFailedErrorMessage(result)).toContain('SpanDays');
      expect(cwLogsMock.commandCalls(CreateExportTaskCommand)).toHaveLength(0);
    });

    it('retries CreateExportTask once when DescribeExportTasks returns FAILED', async () => {
      mockCompletedExport(['example/log-group']);
      cwLogsMock.on(DescribeExportTasksCommand)
        .resolvesOnce({ exportTasks: [{ status: { code: 'FAILED' } }] })
        .resolvesOnce({ exportTasks: [{ status: { code: 'COMPLETED' } }] });

      const result = await invokeHandler(SCHEDULE_EVENT);

      expect(getSucceededPayload(result)).toStrictEqual({ ExportedCount: 1 });
      expect(cwLogsMock.commandCalls(CreateExportTaskCommand)).toHaveLength(2);
      expect(cwLogsMock.commandCalls(DescribeExportTasksCommand)).toHaveLength(2);
    });

    it('returns FAILED when export remains FAILED after one retry', async () => {
      mockCompletedExport(['example/log-group']);
      cwLogsMock.on(DescribeExportTasksCommand).resolves({
        exportTasks: [{ status: { code: 'FAILED' } }],
      });

      const result = await invokeHandler(SCHEDULE_EVENT);

      expect(getFailedErrorMessage(result)).toBe('Export failed for 1 of 1 log group(s): example/log-group');
    });

    it('follows Resource Groups Tagging API pagination and exports every page', async () => {
      taggingMock.on(GetResourcesCommand)
        .resolvesOnce({
          ResourceTagMappingList: [{ ResourceARN: `${LOG_GROUP_ARN_PREFIX}group-a` }],
          PaginationToken: 'page-2',
        })
        .resolvesOnce({
          ResourceTagMappingList: [{ ResourceARN: `${LOG_GROUP_ARN_PREFIX}group-b` }],
        });
      cwLogsMock.on(CreateExportTaskCommand).resolves({ taskId: 'task-1' });
      cwLogsMock.on(DescribeExportTasksCommand).resolves({
        exportTasks: [{ status: { code: 'COMPLETED' } }],
      });

      const result = await invokeHandler(SCHEDULE_EVENT);

      expect(getSucceededPayload(result)).toStrictEqual({ ExportedCount: 2 });
      expect(taggingMock.commandCalls(GetResourcesCommand)).toHaveLength(2);
      expect(taggingMock.commandCalls(GetResourcesCommand)[0].args[0].input).toMatchObject({
        ResourceTypeFilters: ['logs:log-group'],
        TagFilters: [{ Key: 'DailyLogExport', Values: ['Yes'] }],
      });
      expect(taggingMock.commandCalls(GetResourcesCommand)[1].args[0].input.PaginationToken).toBe('page-2');
      expect(cwLogsMock.commandCalls(CreateExportTaskCommand).map((call) => call.args[0].input.logGroupName))
        .toEqual(['group-a', 'group-b']);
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
      expect(cwLogsMock.commandCalls(CreateExportTaskCommand)).toHaveLength(2);
    });

    it('fails the create step when CreateExportTask omits taskId', async () => {
      mockCompletedExport(['example/log-group']);
      cwLogsMock.on(CreateExportTaskCommand).resolves({});

      const result = await invokeHandler(SCHEDULE_EVENT);

      expect(getFailedErrorMessage(result)).toBe('Export failed for 1 of 1 log group(s): example/log-group');
      expect(cwLogsMock.commandCalls(CreateExportTaskCommand)).toHaveLength(DEFAULT_STEP_ATTEMPTS);
    });

    it('fails the create step when CreateExportTask throws a non-limit error', async () => {
      mockCompletedExport(['example/log-group']);
      cwLogsMock.on(CreateExportTaskCommand).rejects(new Error('access denied'));

      const result = await invokeHandler(SCHEDULE_EVENT);

      expect(getFailedErrorMessage(result)).toBe('Export failed for 1 of 1 log group(s): example/log-group');
      expect(cwLogsMock.commandCalls(CreateExportTaskCommand).length).toBeGreaterThanOrEqual(DEFAULT_STEP_ATTEMPTS);
    });

    it('waits while the export task is RUNNING and then completes', async () => {
      mockCompletedExport(['example/log-group']);
      cwLogsMock.on(DescribeExportTasksCommand)
        .resolvesOnce({ exportTasks: [{ status: { code: 'RUNNING' } }] })
        .resolvesOnce({ exportTasks: [{}] })
        .resolvesOnce({ exportTasks: [{ status: { code: 'COMPLETED' } }] });

      const result = await invokeHandler(SCHEDULE_EVENT);

      expect(getSucceededPayload(result)).toStrictEqual({ ExportedCount: 1 });
      expect(cwLogsMock.commandCalls(DescribeExportTasksCommand)).toHaveLength(3);
    });

    it('fails when the export task stays RUNNING past the wait budget', async () => {
      mockCompletedExport(['example/log-group']);
      cwLogsMock.on(DescribeExportTasksCommand).resolves({
        exportTasks: [{ status: { code: 'RUNNING' } }],
      });

      const result = await invokeHandler(SCHEDULE_EVENT);

      expect(getFailedErrorMessage(result)).toBe('Export failed for 1 of 1 log group(s): example/log-group');
      expect(cwLogsMock.commandCalls(CreateExportTaskCommand)).toHaveLength(1);
    });

    it('returns FAILED when an export window is missing', async () => {
      const spy = jest.spyOn(exportWindow, 'listUtcExportWindows').mockReturnValue([undefined as never]);
      mockCompletedExport(['example/log-group']);

      const result = await invokeHandler(SCHEDULE_EVENT);
      spy.mockRestore();

      expect(getFailedErrorMessage(result)).toBe('Export failed for 1 of 1 log group(s): example/log-group');
      expect(cwLogsMock.commandCalls(CreateExportTaskCommand)).toHaveLength(0);
    });

    it('waits and retries CreateExportTask after LimitExceededException', async () => {
      mockCompletedExport(['example/log-group']);
      cwLogsMock.on(CreateExportTaskCommand)
        .rejectsOnce(new LimitExceededException({ message: 'Resource limit exceeded.', $metadata: {} }))
        .resolvesOnce({ taskId: 'cda45419-90ea-4db5-9833-aade86253e66' });

      const result = await invokeHandler(SCHEDULE_EVENT);

      expect(getSucceededPayload(result)).toStrictEqual({ ExportedCount: 1 });
      expect(cwLogsMock.commandCalls(CreateExportTaskCommand)).toHaveLength(2);
      expect(cwLogsMock.commandCalls(DescribeExportTasksCommand)).toHaveLength(1);
    });

  });

  describe('Partial export failure (Params.Export.FailureMode)', () => {
    /** group-a stays FAILED after its one retry; the other groups complete. */
    const mockFirstGroupFailure = (): void => {
      mockCompletedExport(['group-a', 'group-b', 'group-c']);
      cwLogsMock.on(CreateExportTaskCommand, { logGroupName: 'group-a' }).resolves({ taskId: 'failed-task' });
      cwLogsMock.on(DescribeExportTasksCommand, { taskId: 'failed-task' }).resolves({
        exportTasks: [{ status: { code: 'FAILED' } }],
      });
    };

    const exportedLogGroupNames = (): (string | undefined)[] =>
      cwLogsMock.commandCalls(CreateExportTaskCommand).map((call) => call.args[0].input.logGroupName);

    it.each([
      { name: 'FailureMode is omitted', exportInput: undefined },
      { name: 'FailureMode is FAIL_FAST', exportInput: { FailureMode: 'FAIL_FAST' } },
    ])('stops at the first failed log group when $name', async ({ exportInput }) => {
      mockFirstGroupFailure();

      const result = await invokeHandler({
        Params: { ...SCHEDULE_EVENT.Params, ...(exportInput === undefined ? {} : { Export: exportInput }) },
      });

      expect(getFailedErrorMessage(result)).toBe('Export failed for 1 of 3 log group(s); 2 not attempted: group-a');
      expect(exportedLogGroupNames()).toEqual(['group-a', 'group-a']);
    });

    it('exports the remaining log groups and then fails when FailureMode is CONTINUE', async () => {
      mockFirstGroupFailure();
      const logged: unknown[] = [];
      const logSpy = jest.spyOn(console, 'log').mockImplementation((value: unknown) => {
        logged.push(value);
      });

      const result = await invokeHandler({
        Params: { ...SCHEDULE_EVENT.Params, Export: { FailureMode: 'CONTINUE' } },
      });
      logSpy.mockRestore();

      expect(getFailedErrorMessage(result)).toBe('Export failed for 1 of 3 log group(s): group-a');
      expect(exportedLogGroupNames()).toEqual(['group-a', 'group-a', 'group-b', 'group-c']);
      expect(logged).toContainEqual({ exportedCount: 2, functionName: 'unknown' });
    });

    it('returns FAILED without exporting when FailureMode is unknown', async () => {
      mockCompletedExport(['group-a']);

      const result = await invokeHandler({
        Params: { ...SCHEDULE_EVENT.Params, Export: { FailureMode: 'IGNORE' } },
      });

      expect(getFailedErrorMessage(result)).toBe('Params.Export.FailureMode must be one of FAIL_FAST, CONTINUE.');
      expect(cwLogsMock.commandCalls(CreateExportTaskCommand)).toHaveLength(0);
    });
  });

  describe('Environment variable validation', () => {
    it('should return FAILED when BUCKET_NAME is not set', async () => {
      delete process.env.BUCKET_NAME;

      const result = await invokeHandler(SCHEDULE_EVENT);

      const errorMessage = getFailedErrorMessage(result);
      expect(errorMessage).toContain('BUCKET_NAME');
      expect(errorMessage).toContain('Missing required environment variable');

      const validationError = new StrictEnvValidationError([
        { key: 'BUCKET_NAME', message: 'Missing required environment variable: BUCKET_NAME', kind: 'missing' },
      ]);
      expect(errorMessage).toBe(validationError.message);
    });

    it.each([
      { name: 'unset', functionName: undefined },
      { name: 'blank', functionName: '   ' },
    ])('logs functionName unknown when AWS_LAMBDA_FUNCTION_NAME is $name', async ({ functionName }) => {
      const originalFunctionName = process.env.AWS_LAMBDA_FUNCTION_NAME;
      if (functionName === undefined) {
        delete process.env.AWS_LAMBDA_FUNCTION_NAME;
      } else {
        process.env.AWS_LAMBDA_FUNCTION_NAME = functionName;
      }
      mockCompletedExport(['example/log-group']);
      const logged: unknown[] = [];
      const logSpy = jest.spyOn(console, 'log').mockImplementation((value: unknown) => {
        logged.push(value);
      });

      try {
        const result = await invokeHandler(SCHEDULE_EVENT);
        expect(getSucceededPayload(result)).toStrictEqual({ ExportedCount: 1 });
        expect(logged).toContainEqual({ exportedCount: 1, functionName: 'unknown' });
      } finally {
        logSpy.mockRestore();
        if (originalFunctionName === undefined) {
          delete process.env.AWS_LAMBDA_FUNCTION_NAME;
          return;
        }
        process.env.AWS_LAMBDA_FUNCTION_NAME = originalFunctionName;
      }
    });
  });

  describe('Input validation', () => {
    it.each([
      {
        name: 'missing Params',
        payload: {} as LogArchiveScheduleEvent,
      },
      {
        name: 'missing TagKey',
        payload: { Params: { TagValues: ['Yes'] } } as LogArchiveScheduleEvent,
      },
      {
        name: 'missing TagValues',
        payload: { Params: { TagKey: 'DailyLogExport' } } as LogArchiveScheduleEvent,
      },
      {
        name: 'empty TagKey',
        payload: { Params: { TagKey: '', TagValues: ['Yes'] } },
      },
    ])('should return FAILED when $name', async ({ payload }) => {
      const result = await invokeHandler(payload);

      expect(getFailedErrorMessage(result)).toBe(
        'Invalid event: Params.TagKey and Params.TagValues are required.',
      );
    });
  });
});
