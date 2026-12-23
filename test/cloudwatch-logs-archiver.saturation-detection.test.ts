import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { CloudWatchLogsArchiver } from '../src';

describe('CloudWatchLogsArchiver saturation detection omitted or disabled', () => {
  it.each([
    { name: 'omitted', saturationDetection: undefined },
    { name: 'enabled false', saturationDetection: { enabled: false } },
  ])('$name', ({ saturationDetection }) => {
    const app = new App();
    const stack = new Stack(app, 'SaturationDetectionOffStack', {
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
      saturationDetection,
    });
    const template = Template.fromStack(stack);

    template.resourceCountIs('AWS::CloudWatch::Alarm', 0);
    template.resourceCountIs('AWS::SNS::Topic', 0);
  });
});
