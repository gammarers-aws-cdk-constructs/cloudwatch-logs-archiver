import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { Bucket } from 'aws-cdk-lib/aws-s3';
import { CloudWatchLogsArchiver } from '../src';

describe('CloudWatchLogsArchiver with an existing log archive bucket', () => {
  const env = {
    account: '123456789012',
    region: 'us-east-1',
  };
  const targetResource = {
    tagKey: 'DailyLogExport',
    tagValues: ['Yes'],
  };
  const app = new App();
  const stack = new Stack(app, 'ExistingArchiveBucketStack', { env });
  const existingBucket = new Bucket(stack, 'ExistingArchiveBucket');
  new CloudWatchLogsArchiver(stack, 'CloudWatchLogsArchiver', {
    targetResource,
    logArchiveBucket: existingBucket,
  });
  const template = Template.fromStack(stack);

  it('does not create an archive bucket or bucket policy', () => {
    template.resourceCountIs('AWS::S3::Bucket', 1);
    template.resourceCountIs('AWS::S3::BucketPolicy', 0);
  });

  it('points the Lambda environment at the provided bucket', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Environment: {
        Variables: Match.objectLike({
          BUCKET_NAME: { Ref: Match.stringLikeRegexp('ExistingArchiveBucket.*') },
        }),
      },
    });
  });

  it('grants the Lambda role access to the provided bucket', () => {
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Sid: 'LogArchiveBucketAccess',
            Effect: 'Allow',
            Action: ['s3:GetBucketAcl', 's3:PutObject'],
            Resource: Match.arrayWith([
              { 'Fn::GetAtt': [Match.stringLikeRegexp('ExistingArchiveBucket.*'), 'Arn'] },
            ]),
          }),
        ]),
      },
    });
  });

  it('matches snapshot', () => {
    expect(template.toJSON()).toMatchSnapshot('existing-archive-bucket');
  });
});
