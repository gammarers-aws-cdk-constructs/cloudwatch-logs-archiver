import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { CloudWatchLogsArchiveStack } from '../src';

describe('CloudWatchLogsArchiveStack schedule', () => {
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

  it('should have scheduler role for lambda target', () => {
    template.hasResourceProperties('AWS::IAM::Role', Match.objectLike({
      AssumeRolePolicyDocument: {
        Version: '2012-10-17',
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Allow',
            Principal: { Service: 'scheduler.amazonaws.com' },
            Action: 'sts:AssumeRole',
            Condition: Match.anyValue(),
          }),
        ]),
      },
    }));
  });

  it('should have scheduler policy to invoke lambda alias', () => {
    template.hasResourceProperties('AWS::IAM::Policy', Match.objectLike({
      PolicyDocument: {
        Version: '2012-10-17',
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Allow',
            Action: 'lambda:InvokeFunction',
            Resource: { Ref: Match.stringLikeRegexp('LogArchiveFunctionAlias.*') },
          }),
        ]),
      },
    }));
  });

  it('should have schedule that invokes lambda alias with tag key and values', () => {
    template.hasResourceProperties('AWS::Scheduler::Schedule', {
      Description: 'daily CloudWatch Logs archive schedule',
      State: 'ENABLED',
      FlexibleTimeWindow: { Mode: 'OFF' },
      ScheduleExpressionTimezone: 'Etc/UTC',
      ScheduleExpression: 'cron(1 13 * * ? *)',
      GroupName: Match.stringLikeRegexp('LogArchiveScheduleGroup'),
      Target: Match.objectLike({
        Arn: { Ref: Match.stringLikeRegexp('LogArchiveFunctionAlias.*') },
        Input: '{"Params":{"TagKey":"DailyLogExport","TagValues":["Yes"]}}',
        RoleArn: Match.anyValue(),
        RetryPolicy: Match.anyValue(),
      }),
    });
    template.resourceCountIs('AWS::Scheduler::Schedule', 1);
  });

  it('should have a dedicated schedule group for isolated metrics', () => {
    template.resourceCountIs('AWS::Scheduler::ScheduleGroup', 1);
  });
});
