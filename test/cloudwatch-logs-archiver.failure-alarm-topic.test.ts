import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { CloudWatchLogsArchiver } from '../src';

describe('CloudWatchLogsArchiver with failure alarm notification topic', () => {
  const app = new App();
  const stack = new Stack(app, 'CloudWatchLogsArchiveStackWithTopic', {
    env: {
      account: '123456789012',
      region: 'us-east-1',
    },
  });
  const existingTopic = new Topic(stack, 'ExistingAlarmTopic');
  new CloudWatchLogsArchiver(stack, 'CloudWatchLogsArchiver', {
    targetResource: {
      tagKey: 'DailyLogExport',
      tagValues: ['Yes'],
    },
    failureAlarm: {
      notificationTopic: existingTopic,
      minExportedCount: 3,
    },
  });
  const template = Template.fromStack(stack);

  it('should use the provided SNS topic and not create another', () => {
    template.resourceCountIs('AWS::SNS::Topic', 1);
  });

  it('should allow CloudWatch Alarms to publish to the SNS topic', () => {
    template.hasResourceProperties('AWS::SNS::TopicPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Sid: 'AllowCloudWatchAlarmsPublish',
            Effect: 'Allow',
            Action: 'sns:Publish',
            Principal: { Service: 'cloudwatch.amazonaws.com' },
          }),
        ]),
      },
    });
  });

  it('should notify the provided topic and use minExportedCount as the threshold', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmDescription: Match.stringLikeRegexp('ExportedCount is below 3'),
      ComparisonOperator: 'LessThanThreshold',
      Threshold: 3,
      AlarmActions: Match.arrayWith([
        { Ref: Match.stringLikeRegexp('ExistingAlarmTopic.*') },
      ]),
    });
    template.resourceCountIs('AWS::CloudWatch::Alarm', 6);
  });
});
