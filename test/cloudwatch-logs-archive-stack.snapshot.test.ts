import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { CloudWatchLogsArchiveStack } from '../src';

describe('CloudWatchLogsArchiveStack snapshot', () => {
  const app = new App();
  const stack = new CloudWatchLogsArchiveStack(app, 'CloudWatchLogsArchiveStack', {
    env: {
      account: '123456789012',
      region: 'us-east-1',
    },
    targetResource: {
      tagKey: 'DailyLogExport',
      tagValues: ['Yes'],
    },
  });
  const template = Template.fromStack(stack);

  it('should match snapshot', () => {
    expect(template.toJSON()).toMatchSnapshot('archiver');
  });
});
