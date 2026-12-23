import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { CloudWatchLogsArchiveStack } from '../src';

describe('CloudWatchLogsArchiveStack alarm', () => {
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

  it('should not create SNS topics, alarms, or metric filters by default', () => {
    template.resourceCountIs('AWS::SNS::Topic', 0);
    template.resourceCountIs('AWS::SNS::TopicPolicy', 0);
    template.resourceCountIs('AWS::CloudWatch::Alarm', 0);
    template.resourceCountIs('AWS::Logs::MetricFilter', 0);
  });
});
