import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { CloudWatchLogsArchiver } from '../src';

describe('CloudWatchLogsArchiver failure and saturation detection sharing one topic', () => {
  const app = new App();
  const stack = new Stack(app, 'SharedAlarmTopicStack', {
    env: {
      account: '123456789012',
      region: 'us-east-1',
    },
  });
  const sharedTopic = new Topic(stack, 'SharedAlarmTopic');
  new CloudWatchLogsArchiver(stack, 'CloudWatchLogsArchiver', {
    targetResource: {
      tagKey: 'DailyLogExport',
      tagValues: ['Yes'],
    },
    failureDetection: {
      alarmTopic: sharedTopic,
    },
    saturationDetection: {
      enabled: true,
      alarmTopic: sharedTopic,
    },
  });
  const template = Template.fromStack(stack);

  it('should grant CloudWatch publish on the shared topic once', () => {
    template.resourceCountIs('AWS::SNS::Topic', 1);
    template.resourceCountIs('AWS::SNS::TopicPolicy', 1);
    template.hasResourceProperties('AWS::SNS::TopicPolicy', {
      PolicyDocument: {
        Statement: [
          Match.objectLike({
            Sid: 'AllowCloudWatchAlarmsPublish',
          }),
        ],
      },
    });
    template.resourceCountIs('AWS::CloudWatch::Alarm', 8);
  });
});

describe('CloudWatchLogsArchiver failure and saturation detection with different topics', () => {
  const app = new App();
  const stack = new Stack(app, 'SeparateAlarmTopicStack', {
    env: {
      account: '123456789012',
      region: 'us-east-1',
    },
  });
  const failureTopic = new Topic(stack, 'FailureAlarmTopic');
  const saturationTopic = new Topic(stack, 'SaturationAlarmTopic');
  new CloudWatchLogsArchiver(stack, 'CloudWatchLogsArchiver', {
    targetResource: {
      tagKey: 'DailyLogExport',
      tagValues: ['Yes'],
    },
    failureDetection: {
      alarmTopic: failureTopic,
    },
    saturationDetection: {
      enabled: true,
      alarmTopic: saturationTopic,
    },
  });
  const template = Template.fromStack(stack);

  it('should grant CloudWatch publish on each topic', () => {
    template.resourceCountIs('AWS::SNS::Topic', 2);
    template.resourceCountIs('AWS::SNS::TopicPolicy', 2);
  });
});
