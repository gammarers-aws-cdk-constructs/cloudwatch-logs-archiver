import { CreateExportTaskCommand } from '@aws-sdk/client-cloudwatch-logs';
import 'aws-sdk-client-mock-jest';
import { StrictEnvValidationError } from 'strict-env-resolver';
import {
  cwLogsMock,
  expectExportFailureLog,
  getFailedErrorMessage,
  getSucceededPayload,
  invokeHandler,
  mockCompletedExport,
  registerLogArchiveLambdaHarness,
  SCHEDULE_EVENT,
  spyExportFailureLog,
} from './log-archive.lambda-harness';

describe('log archive lambda environment', () => {
  registerLogArchiveLambdaHarness();

  it('should return FAILED when BUCKET_NAME is not set', async () => {
    delete process.env.BUCKET_NAME;
    const errorSpy = spyExportFailureLog();

    const result = await invokeHandler(SCHEDULE_EVENT);

    const errorMessage = getFailedErrorMessage(result);
    expect(errorMessage).toContain('BUCKET_NAME');
    expect(errorMessage).toContain('Missing required environment variable');

    const validationError = new StrictEnvValidationError([
      { key: 'BUCKET_NAME', message: 'Missing required environment variable: BUCKET_NAME', kind: 'missing' },
    ]);
    expect(errorMessage).toBe(validationError.message);
    expect(cwLogsMock).not.toHaveReceivedCommand(CreateExportTaskCommand);
    expectExportFailureLog(errorSpy, {
      tagKey: 'DailyLogExport',
      logGroupNames: undefined,
      errorMessage,
    });
    errorSpy.mockRestore();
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
