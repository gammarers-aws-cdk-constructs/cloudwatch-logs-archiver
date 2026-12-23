import { CreateExportTaskCommand } from '@aws-sdk/client-cloudwatch-logs';
import 'aws-sdk-client-mock-jest';
import {
  cwLogsMock,
  expectExportFailureLog,
  getFailedErrorMessage,
  invokeHandler,
  registerLogArchiveLambdaHarness,
  spyExportFailureLog,
  type LogArchiveScheduleEvent,
} from './log-archive.lambda-harness';

describe('log archive lambda input', () => {
  registerLogArchiveLambdaHarness();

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
    const errorSpy = spyExportFailureLog();

    const result = await invokeHandler(payload);

    expect(getFailedErrorMessage(result)).toBe(
      'Invalid event: Params.TagKey and Params.TagValues are required.',
    );
    expect(cwLogsMock).not.toHaveReceivedCommand(CreateExportTaskCommand);
    expectExportFailureLog(errorSpy, {
      tagKey: payload.Params?.TagKey,
      logGroupNames: undefined,
      errorMessage: 'Invalid event: Params.TagKey and Params.TagValues are required.',
    });
    errorSpy.mockRestore();
  });
});
