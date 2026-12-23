import { isFailureDetectionEnabled } from '../src/cloudwatch-logs-archiver';

describe('isFailureDetectionEnabled', () => {
  it.each([
    { name: 'undefined failure detection props', failureDetection: undefined, expected: false },
    { name: 'empty failure detection props', failureDetection: {}, expected: false },
    { name: 'enabled false', failureDetection: { enabled: false }, expected: false },
    { name: 'enabled true', failureDetection: { enabled: true }, expected: true },
    { name: 'alarm topic only', failureDetection: { alarmTopic: { topicArn: 'arn:aws:sns:us-east-1:123:ops' } }, expected: true },
    { name: 'enabled false with topic', failureDetection: { enabled: false, alarmTopic: { topicArn: 'arn:aws:sns:us-east-1:123:ops' } }, expected: true },
    { name: 'enabled true with topic', failureDetection: { enabled: true, alarmTopic: { topicArn: 'arn:aws:sns:us-east-1:123:ops' } }, expected: true },
  ])('$name', ({ failureDetection, expected }) => {
    expect(isFailureDetectionEnabled(failureDetection)).toBe(expected);
  });
});
