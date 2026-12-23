import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { CloudWatchLogsArchiveStack } from '../src';

describe('CloudWatchLogsArchiveStack with saturation detection enabled', () => {
  const app = new App();
  const stack = new CloudWatchLogsArchiveStack(app, 'CloudWatchLogsArchiveStackSaturationEnabled', {
    env: {
      account: '123456789012',
      region: 'us-east-1',
    },
    targetResource: {
      tagKey: 'DailyLogExport',
      tagValues: ['Yes'],
    },
    saturationDetection: {
      enabled: true,
    },
  });
  const template = Template.fromStack(stack);

  it('should pass saturation detection through and create Duration alarms without SNS', () => {
    template.resourceCountIs('AWS::SNS::Topic', 0);
    template.resourceCountIs('AWS::CloudWatch::Alarm', 2);
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      Namespace: 'AWS/Lambda',
      MetricName: 'Duration',
      ExtendedStatistic: 'p95',
      AlarmActions: Match.absent(),
    });
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      Namespace: 'AWS/Lambda',
      MetricName: 'Duration',
      ExtendedStatistic: 'p99',
      AlarmActions: Match.absent(),
    });
  });
});
