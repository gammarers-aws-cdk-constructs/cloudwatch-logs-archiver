import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { CloudWatchLogsArchiveStack } from '../src';

describe('CloudWatchLogsArchiveStack lambda', () => {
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

  it('should have lambda execution role with basic and durable execution policies', () => {
    template.hasResourceProperties('AWS::IAM::Role', {
      Description: 'daily CloudWatch Logs archive lambda exec role.',
      AssumeRolePolicyDocument: {
        Version: '2012-10-17',
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Allow',
            Principal: { Service: 'lambda.amazonaws.com' },
            Action: 'sts:AssumeRole',
          }),
        ]),
      },
    });
  });

  it('should have lambda role policy for log archive bucket access', () => {
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Version: '2012-10-17',
        Statement: Match.arrayWith([
          Match.objectLike({
            Sid: 'LogArchiveBucketAccess',
            Effect: 'Allow',
            Action: ['s3:GetBucketAcl', 's3:PutObject'],
            Resource: Match.anyValue(),
          }),
        ]),
      },
      Roles: Match.arrayWith([
        { Ref: Match.stringLikeRegexp('LambdaExecutionRole.*') },
      ]),
    });
  });

  it('should have lambda function with durable config and archive settings', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Handler: 'index.handler',
      Runtime: 'nodejs24.x',
      Architectures: ['arm64'],
      Description: 'A function to archive logs s3 bucket from CloudWatch Logs.',
      Timeout: 900,
      MemorySize: 512,
      Code: {
        S3Bucket: Match.anyValue(),
        S3Key: Match.stringLikeRegexp('.*.zip'),
      },
      Environment: {
        Variables: {
          AWS_NODEJS_CONNECTION_REUSE_ENABLED: '1',
          BUCKET_NAME: { Ref: Match.stringLikeRegexp('LogArchiveBucket.*') },
        },
      },
      Role: {
        'Fn::GetAtt': [Match.stringLikeRegexp('LambdaExecutionRole.*'), 'Arn'],
      },
      DurableConfig: {
        ExecutionTimeout: 7200,
        RetentionPeriodInDays: 1,
      },
    });
  });

  it('retains the Lambda log group after a successful create', () => {
    template.hasResource('AWS::Logs::LogGroup', {
      DeletionPolicy: 'RetainExceptOnCreate',
      UpdateReplacePolicy: 'Retain',
      Properties: Match.objectLike({
        RetentionInDays: 90,
      }),
    });
  });

  it('should have lambda alias for scheduler target', () => {
    template.hasResourceProperties('AWS::Lambda::Alias', {
      Name: 'live',
      FunctionVersion: Match.anyValue(),
    });
  });
});
