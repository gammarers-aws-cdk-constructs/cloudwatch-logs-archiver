import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { Bucket } from 'aws-cdk-lib/aws-s3';
import { CloudWatchLogsArchiveStack } from '../src';

describe('CloudWatchLogsArchiveStack with an existing log archive bucket', () => {
  const env = {
    account: '123456789012',
    region: 'us-east-1',
  };
  const app = new App();
  const bucketStack = new Stack(app, 'SharedArchiveBucketStack', { env });
  const existingBucket = Bucket.fromBucketName(bucketStack, 'SharedArchiveBucket', 'org-log-archive');
  const stack = new CloudWatchLogsArchiveStack(app, 'ExistingArchiveBucketArchiveStack', {
    env,
    targetResource: {
      tagKey: 'DailyLogExport',
      tagValues: ['Yes'],
    },
    logArchiveBucket: existingBucket,
  });
  const template = Template.fromStack(stack);

  it('does not create an archive bucket', () => {
    template.resourceCountIs('AWS::S3::Bucket', 0);
    template.resourceCountIs('AWS::S3::BucketPolicy', 0);
  });

  it('points the Lambda environment at the provided bucket name', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          BUCKET_NAME: 'org-log-archive',
        }),
      },
    });
  });
});
