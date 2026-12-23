import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { CloudWatchLogsArchiver } from '../src';

describe('CloudWatchLogsArchiver saturation detection with an alarm topic', () => {
  const app = new App();
  const stack = new Stack(app, 'SaturationDetectionTopicStack', {
    env: {
      account: '123456789012',
      region: 'us-east-1',
    },
  });
  const existingTopic = new Topic(stack, 'ExistingSaturationTopic');
  new CloudWatchLogsArchiver(stack, 'CloudWatchLogsArchiver', {
    targetResource: {
      tagKey: 'DailyLogExport',
      tagValues: ['Yes'],
    },
    saturationDetection: {
      enabled: true,
      alarmTopic: existingTopic,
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

  it('should notify the provided topic from both Duration alarms', () => {
    template.resourceCountIs('AWS::CloudWatch::Alarm', 2);
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      Namespace: 'AWS/Lambda',
      MetricName: 'Duration',
      ExtendedStatistic: 'p95',
      AlarmActions: Match.arrayWith([
        { Ref: Match.stringLikeRegexp('ExistingSaturationTopic.*') },
      ]),
    });
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      Namespace: 'AWS/Lambda',
      MetricName: 'Duration',
      ExtendedStatistic: 'p99',
      AlarmActions: Match.arrayWith([
        { Ref: Match.stringLikeRegexp('ExistingSaturationTopic.*') },
      ]),
    });
  });
});
