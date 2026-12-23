import { App, Stack } from 'aws-cdk-lib';
import { CloudWatchLogsArchiver } from '../src';

describe('CloudWatchLogsArchiver targetResource', () => {
  const env = {
    account: '123456789012',
    region: 'us-east-1',
  };

  const synthesize = (targetResource: { tagKey: string; tagValues: string[] }): void => {
    const app = new App();
    const stack = new Stack(app, 'TagCriteriaStack', { env });
    new CloudWatchLogsArchiver(stack, 'CloudWatchLogsArchiver', {
      targetResource,
    });
  };

  it.each([
    { name: 'blank tagKey', targetResource: { tagKey: '  ', tagValues: ['Yes'] }, message: 'targetResource.tagKey' },
    { name: 'reserved tagKey prefix', targetResource: { tagKey: 'aws:Name', tagValues: ['Yes'] }, message: 'aws:' },
    { name: 'empty tagValues', targetResource: { tagKey: 'DailyLogExport', tagValues: [] }, message: 'targetResource.tagValues' },
    { name: 'blank tagValues entry', targetResource: { tagKey: 'DailyLogExport', tagValues: [''] }, message: 'targetResource.tagValues' },
  ])('fails synth when targetResource has $name', ({ targetResource, message }) => {
    expect(() => synthesize(targetResource)).toThrow(message);
  });
});
