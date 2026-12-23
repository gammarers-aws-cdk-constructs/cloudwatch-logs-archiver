import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { CloudWatchLogsArchiveStack } from '../src';

describe('CloudWatchLogsArchiveStack with failure alarms enabled', () => {
  const app = new App();
  const stack = new CloudWatchLogsArchiveStack(app, 'CloudWatchLogsArchiveStackAlarmsEnabled', {
    env: {
      account: '123456789012',
      region: 'us-east-1',
    },
    targetResource: {
      tagKey: 'DailyLogExport',
      tagValues: ['Yes'],
    },
    failureDetection: {
      enabled: true,
    },
  });
  const template = Template.fromStack(stack);

  it('should not create an SNS topic', () => {
    template.resourceCountIs('AWS::SNS::Topic', 0);
    template.resourceCountIs('AWS::SNS::TopicPolicy', 0);
  });

  it('should create Lambda, scheduler, and export alarms without SNS actions', () => {
    template.resourceCountIs('AWS::CloudWatch::Alarm', 6);
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      Namespace: 'AWS/Lambda',
      MetricName: 'Errors',
      AlarmActions: Match.absent(),
    });
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      Namespace: 'AWS/Lambda',
      MetricName: 'Throttles',
      AlarmActions: Match.absent(),
    });
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      Namespace: 'CloudWatchLogsArchiver',
      MetricName: 'ExportFailed',
      AlarmActions: Match.absent(),
    });
    template.hasResourceProperties('AWS::Logs::MetricFilter', {
      FilterPattern: '"Log archiver completed with export failures"',
    });
  });

  it('should extract ExportedCount from Lambda JSON logs', () => {
    template.hasResourceProperties('AWS::Logs::MetricFilter', {
      FilterPattern: '{ ($.message.exportedCount = "*") && ($.message.functionName = "*") }',
      MetricTransformations: Match.arrayWith([
        Match.objectLike({
          MetricNamespace: 'CloudWatchLogsArchiver',
          MetricName: 'ExportedCount',
          MetricValue: '$.message.exportedCount',
          Unit: 'Count',
        }),
      ]),
    });
  });
});
