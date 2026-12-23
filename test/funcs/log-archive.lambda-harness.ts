import {
  LocalDurableTestRunner,
  type TestResult,
} from '@aws/durable-execution-sdk-js-testing';
import {
  CloudWatchLogsClient,
  CreateExportTaskCommand,
  DescribeExportTasksCommand,
} from '@aws-sdk/client-cloudwatch-logs';
import {
  GetResourcesCommand,
  ResourceGroupsTaggingAPIClient,
} from '@aws-sdk/client-resource-groups-tagging-api';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { mockClient } from 'aws-sdk-client-mock';
import { handler } from '../../src/funcs/log-archive.lambda';
import { EXPORT_FAILURE_LOG_MESSAGE } from '../../src/settings/consts';

/**
 * Scheduler / durable input shape matching EventBridge Scheduler target payload
 * (see `cloudwatch-logs-archiver` ScheduleTargetInput).
 */
export type LogArchiveScheduleEvent = {
  Params: {
    TagKey: string;
    TagValues: string[];
    Export?: unknown;
  };
};

export const SCHEDULE_EVENT: LogArchiveScheduleEvent = {
  Params: {
    TagKey: 'DailyLogExport',
    TagValues: ['Yes'],
  },
};

export const LOG_GROUP_ARN_PREFIX = 'arn:aws:logs:us-east-1:123456789012:log-group:';

/** Default durable step attempts, including the first try. */
export const DEFAULT_STEP_ATTEMPTS = 6;

export const cwLogsMock = mockClient(CloudWatchLogsClient);
export const taggingMock = mockClient(ResourceGroupsTaggingAPIClient);
export const runner = new LocalDurableTestRunner<{ ExportedCount: number }>({ handlerFunction: handler });

let skipTimeDate: DateConstructor = Date;

export const mockCompletedExport = (logGroupNames: readonly string[]): void => {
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
export const pinNow = (iso: string): void => {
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

export const invokeHandler = async (event: LogArchiveScheduleEvent): Promise<TestResult<{ ExportedCount: number }>> =>
  runner.run({ payload: event });

export const getSucceededPayload = (execution: TestResult<{ ExportedCount: number }>): unknown => {
  expect(execution.getStatus()).toBe('SUCCEEDED');
  return execution.getResult();
};

export const getFailedErrorMessage = (execution: TestResult<{ ExportedCount: number }>): string => {
  expect(execution.getStatus()).toBe('FAILED');
  const errorMessage = execution.getError().errorMessage;
  expect(errorMessage).toEqual(expect.any(String));
  return `${errorMessage}`;
};

export const operationNames = (execution: TestResult<{ ExportedCount: number }>): (string | undefined)[] =>
  execution.getOperations().map((operation) => operation.getName());

export const childOperationNames = (
  execution: TestResult<{ ExportedCount: number }>,
  parentName: string,
): (string | undefined)[] => {
  const parent = execution.getOperations().find((operation) => operation.getName() === parentName);
  expect(parent).toBeDefined();
  expect(parent?.getId()).toBeDefined();
  return parent?.getChildOperations().map((child) => child.getName()) ?? [];
};

const clientFromMockCall = <TClient>(
  calls: ReadonlyArray<{ thisValue?: unknown }>,
  Client: new (...args: never[]) => TClient,
): TClient => {
  const client = calls[0]?.thisValue;
  expect(client).toBeInstanceOf(Client);
  return client as TClient;
};

const expectNodeHttpTimeouts = async (requestHandler: unknown): Promise<void> => {
  const resolved = typeof requestHandler === 'function'
    ? await (requestHandler as () => Promise<unknown>)()
    : requestHandler;
  expect(resolved).toBeInstanceOf(NodeHttpHandler);
  const provider = (resolved as unknown as {
    configProvider: Promise<{ connectionTimeout?: number; requestTimeout?: number }>;
  }).configProvider;
  await expect(provider).resolves.toMatchObject({
    connectionTimeout: 5_000,
    requestTimeout: 30_000,
  });
};

export const expectConstructedClientTimeouts = async (): Promise<void> => {
  const logsClient = clientFromMockCall(cwLogsMock.calls(), CloudWatchLogsClient);
  const taggingClient = clientFromMockCall(taggingMock.calls(), ResourceGroupsTaggingAPIClient);
  await expectNodeHttpTimeouts(await logsClient.config.requestHandler);
  await expectNodeHttpTimeouts(await taggingClient.config.requestHandler);
};

export const spyExportFailureLog = (): jest.SpiedFunction<typeof console.error> =>
  jest.spyOn(console, 'error').mockImplementation(() => undefined);

export const expectExportFailureLog = (
  errorSpy: jest.SpiedFunction<typeof console.error>,
  details: { tagKey?: string; logGroupNames?: string[]; errorMessage: string },
): void => {
  expect(errorSpy).toHaveBeenCalledWith(EXPORT_FAILURE_LOG_MESSAGE, details);
};

export const registerLogArchiveLambdaHarness = (): void => {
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
    delete process.env.BUCKET_NAME;
  });
};
