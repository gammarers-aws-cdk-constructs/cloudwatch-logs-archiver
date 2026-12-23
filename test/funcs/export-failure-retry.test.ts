import { ExportFailureRetry, shouldRetryFailedExport } from '../../src/funcs/core/export-failure-retry';

describe('shouldRetryFailedExport', () => {
  it.each([
    { name: 'first failure', failureRetry: ExportFailureRetry.FIRST, expected: true },
    { name: 'already retried', failureRetry: ExportFailureRetry.RETRIED, expected: false },
  ])('$name', ({ failureRetry, expected }) => {
    expect(shouldRetryFailedExport(failureRetry)).toBe(expected);
  });
});
