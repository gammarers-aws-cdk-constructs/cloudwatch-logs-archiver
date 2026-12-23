import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { CloudWatchLogsArchiveStack } from '../src';

describe('CloudWatchLogsArchiveStack bucket', () => {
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

  it('should have bucket encryption', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      BucketEncryption: Match.objectEquals({
        ServerSideEncryptionConfiguration: [
          {
            ServerSideEncryptionByDefault: {
              SSEAlgorithm: 'AES256',
            },
          },
        ],
      }),
    });
  });

  it('should have bucket resource policy for CloudWatch Logs export', () => {
    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Version: '2012-10-17',
        Statement: Match.arrayWith([
          Match.objectLike({
            Sid: 'AllowCloudWatchLogsExportGetBucketAcl',
            Effect: 'Allow',
            Action: 's3:GetBucketAcl',
            Principal: {
              Service: 'logs.us-east-1.amazonaws.com',
            },
            Condition: {
              StringEquals: {
                'aws:SourceAccount': ['123456789012'],
              },
              ArnLike: {
                'aws:SourceArn': ['arn:aws:logs:us-east-1:123456789012:log-group:*'],
              },
            },
          }),
          Match.objectLike({
            Sid: 'AllowCloudWatchLogsExportPutObject',
            Effect: 'Allow',
            Action: 's3:PutObject',
            Principal: {
              Service: 'logs.us-east-1.amazonaws.com',
            },
            Condition: {
              StringEquals: {
                's3:x-amz-acl': 'bucket-owner-full-control',
                'aws:SourceAccount': ['123456789012'],
              },
              ArnLike: {
                'aws:SourceArn': ['arn:aws:logs:us-east-1:123456789012:log-group:*'],
              },
            },
          }),
        ]),
      },
    });
  });
});
