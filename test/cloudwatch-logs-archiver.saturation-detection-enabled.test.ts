import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { CloudWatchLogsArchiver } from '../src';

describe('CloudWatchLogsArchiver saturation detection enabled without a topic', () => {
  const app = new App();
  const stack = new Stack(app, 'SaturationDetectionEnabledStack', {
    env: {
      account: '123456789012',
      region: 'us-east-1',
    },
  });
  new CloudWatchLogsArchiver(stack, 'CloudWatchLogsArchiver', {
    targetResource: {
      tagKey: 'DailyLogExport',
      tagValues: ['Yes'],
    },
    saturationDetection: {
      enabled: true,
    },
  });
  const template = Template.fromStack(stack);

  it('should create p95 and p99 Duration alarms without SNS actions', () => {
    template.resourceCountIs('AWS::CloudWatch::Alarm', 2);
    template.resourceCountIs('AWS::SNS::Topic', 0);
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      Namespace: 'AWS/Lambda',
      MetricName: 'Duration',
      ExtendedStatistic: 'p95',
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      Threshold: 720_000,
      AlarmActions: Match.absent(),
    });
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      Namespace: 'AWS/Lambda',
      MetricName: 'Duration',
      ExtendedStatistic: 'p99',
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      Threshold: 810_000,
      AlarmActions: Match.absent(),
    });
  });
});
