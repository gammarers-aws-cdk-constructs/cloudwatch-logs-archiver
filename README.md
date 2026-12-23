# CloudWatch Logs Archiver (CDK v2)

[![npm version](https://img.shields.io/npm/v/cloudwatch-logs-archiver?style=flat-square)](https://www.npmjs.com/package/cloudwatch-logs-archiver)
[![license](https://img.shields.io/npm/l/cloudwatch-logs-archiver?style=flat-square)](https://www.npmjs.com/package/cloudwatch-logs-archiver)
[![Node.js](https://img.shields.io/node/v/cloudwatch-logs-archiver?style=flat-square)](https://www.npmjs.com/package/cloudwatch-logs-archiver)
[![build](https://img.shields.io/github/actions/workflow/status/gammarers-aws-cdk-constructs/cloudwatch-logs-archiver/build.yml?label=build&style=flat-square)](https://github.com/gammarers-aws-cdk-constructs/cloudwatch-logs-archiver/actions/workflows/build.yml)

[![View on Construct Hub](https://constructs.dev/badge?package=cloudwatch-logs-archiver)](https://constructs.dev/packages/cloudwatch-logs-archiver)

An AWS CDK construct that archives CloudWatch Logs to S3 every day. Log groups are selected by resource tags; the previous UTC calendar day's logs are exported to a secure S3 bucket on a fixed schedule (13:01 UTC). Set `logExport` when the retention window or the S3 key layout should differ from that default.

## Features

- **Scheduled daily export** – EventBridge Scheduler runs once per day at 13:01 UTC.
- **Tag-based selection** – Uses the Resource Groups Tagging API to find CloudWatch Log groups by tag (e.g. `DailyLogExport` = `Yes`); only tagged groups are archived.
- **Durable Lambda execution** – Export logic runs in a single Lambda with [AWS Durable Execution](https://docs.aws.amazon.com/lambda/latest/dg/durable-getting-started.html), creating export tasks and waiting until completion (up to 2 hours) so many log groups can be processed in one run.
- **Configurable UTC export window** – By default, exports the previous UTC calendar day (`00:00:00.000`–`23:59:59.999`) with S3 prefix `{logGroup}/{yyyy}/{mm}/{dd}/`. `logExport.endOffsetDays`, `logExport.spanDays` (1–31), and `logExport.destinationPrefixTemplate` change the window and key layout. Each day is its own export task, oldest day first. On the daily schedule, `spanDays` above 1 writes another copy of overlapping days, because each task id gets its own objects.
- **Export slot wait/retry** – On `LimitExceededException` (one concurrent export per account/region), waits with Durable execution and retries `CreateExportTask`, logging the failure reason.
- **Serial exports** – Processes one log group at a time so the account/region export quota is respected.
- **Choosable partial-failure handling** – By default a run stops at the first log group that fails. Set `logExport.failureMode` to `ExportFailureMode.CONTINUE` to export the remaining log groups first. Either way the run fails and names the failed log groups.
- **Secure bucket** – By default, an S3 bucket from [`s3-secure-bucket`](https://www.npmjs.com/package/s3-secure-bucket) (`CLOUD_WATCH_LOG_ARCHIVE_BUCKET`) with a resource policy allowing CloudWatch Logs export tasks to deliver data. Pass `logArchiveBucket` to export to an existing archive bucket or an organization-shared bucket instead.
- **Failure detection and notification** – Optional CloudWatch Alarms on Lambda errors and throttles, the export-failure log, EventBridge Scheduler target errors / dropped invocations, and insufficient `ExportedCount`. Off by default. Enable with `failureDetection.enabled`, or by passing an existing SNS topic as `failureDetection.alarmTopic`. The construct never creates a topic.
- **Saturation detection** – Optional p95 and p99 Duration alarms when the archive Lambda nears its 15-minute timeout. Off by default. Created only when `saturationDetection.enabled` is `true`. Pass an existing SNS topic as `saturationDetection.alarmTopic` to receive notifications (the construct never creates a topic).

## How it works

1. **Schedule** – EventBridge Scheduler invokes the Lambda alias `live` daily at **13:01 UTC** with `Params.TagKey`, `Params.TagValues`, and, when you set `logExport`, `Params.Export`.
2. **Discovery** – The Lambda resolves matching CloudWatch Log groups via the Resource Groups Tagging API.
3. **Export** – For each log group (one at a time), it calls `CreateExportTask` once per UTC day in the window (default: the previous UTC calendar day, oldest day first) and waits on `DescribeExportTasks` until completion. Objects go to the bucket created by the construct, or to `logArchiveBucket` when you pass one.
4. **Retries** – `LimitExceededException` triggers a Durable wait and another create attempt; a `FAILED` task status is retried once.
5. **Partial failure** – A log group fails when its export task is still `FAILED` after that retry. With `ExportFailureMode.FAIL_FAST` (default) the run stops there, and later log groups are not exported until the next run. With `ExportFailureMode.CONTINUE` the remaining log groups are still exported.
6. **Notify on failure** – If any export fails, the Lambda throws. The error message lists up to ten failed log group names and, after a `FAIL_FAST` stop, how many log groups were not attempted. The structured `ERROR` log lists every failed log group in `failedLogGroups`. `ExportedCount` counts only successful log groups. When failure alarms are enabled (`failureDetection.enabled` or `failureDetection.alarmTopic`), CloudWatch Alarms fire on Lambda errors and throttles, that export-failure log, Scheduler delivery failures, and insufficient `ExportedCount`. When saturation detection is enabled (`saturationDetection.enabled`), p95 and p99 Duration alarms fire as an invocation segment nears the 15-minute function timeout. Those Duration alarms watch each invocation segment that is not suspended on a durable wait; they do not measure the durable `executionTimeout`. Notifications are sent only when you pass an existing SNS topic. A successful run does not send a notification.

Log groups that do not match `targetResource` are not exported and do not raise a failure. A run that matches zero groups succeeds and emits `ExportedCount` 0. With failure alarms enabled, that 0 is below the default `minExportedCount` of 1, so the `ExportedCount` alarm fires.

Waits and limits below are not configurable via props today.

| What | Value |
|------|--------|
| DescribeExportTasks interval while `RUNNING` | 10 seconds |
| DescribeExportTasks interval while `PENDING` or unknown | 3 seconds |
| Wait after `LimitExceededException` | 30 seconds |
| Retry after a `FAILED` task | once, after 3 seconds |
| Lambda `timeout` | 15 minutes |
| Durable `executionTimeout` | 2 hours |
| Durable `retentionPeriod` | 1 day |

## Installation

### npm

```bash
npm install cloudwatch-logs-archiver
```

### yarn

```bash
yarn add cloudwatch-logs-archiver
```

### pnpm

```bash
pnpm add cloudwatch-logs-archiver
```

## Usage

### Minimal deployable app

Use `CloudWatchLogsArchiveStack` when you want a dedicated stack you can deploy as-is.

```typescript
import { App } from 'aws-cdk-lib';
import { CloudWatchLogsArchiveStack } from 'cloudwatch-logs-archiver';

const app = new App();

new CloudWatchLogsArchiveStack(app, 'CloudWatchLogsArchiveStack', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION,
  },
  targetResource: {
    tagKey: 'DailyLogExport',
    tagValues: ['Yes'],
  },
});

app.synth();
```

Deploy checklist:

1. Install this package and peers (`aws-cdk-lib`, `constructs`, `lambda-failure-detector`, `lambda-saturation-detector`, `resource-criteria-validator`) in your CDK app.
2. Tag the CloudWatch Log groups to archive (for example `DailyLogExport` = `Yes`) before the first schedule run. When you pass `logArchiveBucket`, that bucket must already allow CloudWatch Logs export tasks.
3. From the CDK app: `npx cdk deploy CloudWatchLogsArchiveStack`

To add the archiver to an existing stack, use the construct and pass the tag key and values. Only log groups that have this tag (with one of the given values) are archived.

```typescript
import { CloudWatchLogsArchiver } from 'cloudwatch-logs-archiver';

new CloudWatchLogsArchiver(this, 'CloudWatchLogsArchiver', {
  targetResource: {
    tagKey: 'DailyLogExport',
    tagValues: ['Yes'],
  },
});
```

### Failure detection

Failure detection is off by default. Alarms are created when `failureDetection.enabled` is `true`, or when you pass `failureDetection.alarmTopic`. The construct does not create a topic. Omit `alarmTopic` to create the alarms without an SNS action.

```typescript
import { Topic } from 'aws-cdk-lib/aws-sns';
import { CloudWatchLogsArchiver } from 'cloudwatch-logs-archiver';

const failureAlarmTopic = new Topic(this, 'ArchiverFailureAlarmTopic');

new CloudWatchLogsArchiver(this, 'CloudWatchLogsArchiver', {
  targetResource: {
    tagKey: 'DailyLogExport',
    tagValues: ['Yes'],
  },
  failureDetection: {
    alarmTopic: failureAlarmTopic,
  },
});
```

To create the failure alarms without a topic:

```typescript
new CloudWatchLogsArchiver(this, 'CloudWatchLogsArchiver', {
  targetResource: {
    tagKey: 'DailyLogExport',
    tagValues: ['Yes'],
  },
  failureDetection: {
    enabled: true,
  },
});
```

### Saturation detection

Saturation detection is off by default. Duration alarms are created only when `saturationDetection.enabled` is `true`. The construct does not create a topic. Omit `alarmTopic` to create the alarms without an SNS action.

The p95 alarm threshold is 80% of the 15-minute function timeout (720,000 ms). The p99 alarm threshold is 90% of that timeout (810,000 ms). Those Duration alarms watch each invocation segment that is not suspended on a durable wait; they do not measure the durable `executionTimeout`.

```typescript
import { Topic } from 'aws-cdk-lib/aws-sns';
import { CloudWatchLogsArchiver } from 'cloudwatch-logs-archiver';

const saturationAlarmTopic = new Topic(this, 'ArchiverSaturationAlarmTopic');

new CloudWatchLogsArchiver(this, 'CloudWatchLogsArchiver', {
  targetResource: {
    tagKey: 'DailyLogExport',
    tagValues: ['Yes'],
  },
  saturationDetection: {
    enabled: true,
    alarmTopic: saturationAlarmTopic,
  },
});
```

To export more than the previous UTC day, or to change the S3 key layout:

```typescript
new CloudWatchLogsArchiver(this, 'CloudWatchLogsArchiver', {
  targetResource: {
    tagKey: 'DailyLogExport',
    tagValues: ['Yes'],
  },
  logExport: {
    endOffsetDays: 1,
    spanDays: 7,
    destinationPrefixTemplate: '{yyyy}/{mm}/{dd}/{logGroup}/',
  },
});
```

`spanDays` above 1 still runs on the daily schedule, so each later run exports the overlapping days again. CloudWatch Logs writes a new task id for every `CreateExportTask`, and those objects stay in the bucket.

To keep exporting the other log groups when one fails:

```typescript
import { CloudWatchLogsArchiver, ExportFailureMode } from 'cloudwatch-logs-archiver';

new CloudWatchLogsArchiver(this, 'CloudWatchLogsArchiver', {
  targetResource: {
    tagKey: 'DailyLogExport',
    tagValues: ['Yes'],
  },
  logExport: {
    failureMode: ExportFailureMode.CONTINUE,
  },
});
```

To export to an existing archive bucket, pass `logArchiveBucket`. The construct does not create a bucket and does not change the bucket policy. The bucket must already allow CloudWatch Logs export tasks in this account and region.

```typescript
import { Bucket } from 'aws-cdk-lib/aws-s3';
import { CloudWatchLogsArchiver } from 'cloudwatch-logs-archiver';

const archiveBucket = Bucket.fromBucketName(this, 'ArchiveBucket', 'org-log-archive');

new CloudWatchLogsArchiver(this, 'CloudWatchLogsArchiver', {
  targetResource: {
    tagKey: 'DailyLogExport',
    tagValues: ['Yes'],
  },
  logArchiveBucket: archiveBucket,
});
```

For one-time or ad-hoc exports (for example a historical date range), see [AWS CloudWatch Logs Exporter](https://github.com/gammarers/aws-cloud-watch-logs-exporter). It can produce the same S3 key layout.

## Options

### `CloudWatchLogsArchiver`

| Option | Type | Description |
|--------|------|-------------|
| `targetResource` | `ConstructResourceTagCriteria` | Tag filter to identify which log groups to archive daily. |
| `failureDetection` | `CloudWatchLogsArchiverFailureDetectionProps` | Optional failure alarms. Created when `enabled` is true or `alarmTopic` is set. |
| `saturationDetection` | `CloudWatchLogsArchiverSaturationDetectionProps` | Optional Duration saturation alarms. Created only when `enabled` is true. |
| `logExport` | `LogExportOptions` | Optional UTC window, S3 prefix, and failure mode. Omitted properties keep the previous UTC day, one day, `{logGroup}/{yyyy}/{mm}/{dd}/`, and `FAIL_FAST`. |
| `logArchiveBucket` | `s3.IBucket` | Existing bucket that receives exported objects. Omit to create a new `CLOUD_WATCH_LOG_ARCHIVE_BUCKET`. The construct does not change the bucket policy. |

### `CloudWatchLogsArchiveStack`

Inherits standard [`StackProps`](https://docs.aws.amazon.com/cdk/api/v2/docs/aws-cdk-lib.StackProps.html) plus the `CloudWatchLogsArchiver` options:

| Option | Type | Description |
|--------|------|-------------|
| `targetResource` | `ConstructResourceTagCriteria` | Tag filter passed through to `CloudWatchLogsArchiver`. |
| `failureDetection` | `CloudWatchLogsArchiverFailureDetectionProps` | Passed through to `CloudWatchLogsArchiver`. |
| `saturationDetection` | `CloudWatchLogsArchiverSaturationDetectionProps` | Passed through to `CloudWatchLogsArchiver`. |
| `logExport` | `LogExportOptions` | Passed through to `CloudWatchLogsArchiver`. |
| `logArchiveBucket` | `s3.IBucket` | Passed through to `CloudWatchLogsArchiver`. |

### `CloudWatchLogsArchiverFailureDetectionProps`

| Property | Type | Description |
|----------|------|-------------|
| `enabled` | `boolean` | When `true`, create failure CloudWatch Alarms even without a topic (default `false`). Implied when `alarmTopic` is set. |
| `alarmTopic` | `sns.ITopic` | Existing SNS topic for failure ALARM-state notifications. Specifying a topic also enables failure alarms. The construct never creates a topic. |
| `minExportedCount` | `number` | Minimum `ExportedCount` expected per daily run (default `1`). The alarm fires below this value, or when no datapoint is emitted. Set to `0` to alarm only when the metric is missing. |

### `CloudWatchLogsArchiverSaturationDetectionProps`

| Property | Type | Description |
|----------|------|-------------|
| `enabled` | `boolean` | When `true`, create p95 and p99 Duration alarms (default `false`). |
| `alarmTopic` | `sns.ITopic` | Existing SNS topic for saturation ALARM-state notifications. The construct never creates a topic. |

### `ConstructResourceTagCriteria`

From [`resource-criteria-validator`](https://www.npmjs.com/package/resource-criteria-validator). Synthesis rejects a blank key or value, a key that starts with `aws:`, and text that AWS tags do not allow.

| Property | Type | Description |
|----------|------|-------------|
| `tagKey` | `string` | Tag key used for discovery (e.g. `"DailyLogExport"`, `"Environment"`). |
| `tagValues` | `string[]` | Tag values to match; log groups with any of these values are included (e.g. `['Yes']`). At least one value is required. |

### `LogExportOptions`

| Property | Type | Description |
|----------|------|-------------|
| `endOffsetDays` | `number` | UTC calendar days before today that the window ends on (default `1`, yesterday). Integer ≥ 1. |
| `spanDays` | `number` | How many UTC days to export, ending on that day (default `1`, maximum `31`). Each day is one `CreateExportTask`, oldest first. Above 1, the daily schedule exports overlapping days again and a new task id stores another copy. |
| `destinationPrefixTemplate` | `string` | S3 key prefix. Tokens in curly braces: `logGroup`, `yyyy`, `mm`, `dd`. Default `{logGroup}/{yyyy}/{mm}/{dd}/`. `logGroup` replaces `/` with `-`, removes one leading `-`, and replaces `.` with `--`. Other characters must be letters, digits, or `.` `-` `_` `/` `#`. |
| `failureMode` | `ExportFailureMode` | What a run does when a log group fails (default `ExportFailureMode.FAIL_FAST`). |

### `ExportFailureMode`

| Value | Description |
|-------|-------------|
| `FAIL_FAST` | Stop at the first failed log group. Later log groups are not exported in that run. |
| `CONTINUE` | Export every remaining log group, then fail the run. |

## API

See [API.md](API.md).

## Requirements

- **Node.js** >= 20.0.0
- **AWS CDK** (peer): `aws-cdk-lib` ^2.232.0
- **Constructs** (peer): `constructs` ^10.5.1
- **lambda-failure-detector** (peer): `^0.4.4`
- **lambda-saturation-detector** (peer): `^0.2.4`
- **resource-criteria-validator** (peer): `^0.4.1`

## Notes

- **Partial failure** – One failed log group always makes the run fail, so the Lambda `Errors` alarm fires in both failure modes. With `FAIL_FAST`, the log groups after the failure are not exported that day, and the next daily run exports only its own window. Re-export the missed days with `spanDays` or an ad-hoc export. `CONTINUE` avoids this but keeps a run with a broken log group going until every group is tried.
- **Repeated exports** – `spanDays` above 1 runs again on the next daily schedule, so overlapping days are exported again. Each `CreateExportTask` gets a new task id, and those objects stay in the bucket.
- **Permissions** – The Lambda role can call `tag:GetResources`, `logs:CreateExportTask`, and `logs:DescribeExportTasks`, and it can `s3:GetBucketAcl` and `s3:PutObject` on the archive bucket. It does not receive permission to read or delete the exported objects.
- **Existing archive bucket** – When `logArchiveBucket` is set, the construct grants the Lambda role access to that bucket and leaves the bucket policy unchanged. CloudWatch Logs export still requires the bucket policy to allow `logs.<region>.amazonaws.com` to call `s3:GetBucketAcl` and `s3:PutObject` for log groups in this account.

## Troubleshooting

- **Where to look** – The construct creates a Lambda log group with 90-day retention. A failed first create deletes it with the rollback. After a successful create, stack deletion and replacement retain the log group. Export failures are an `ERROR` log whose message starts with `Log archiver completed with export failures` and includes `failedLogGroups`.
- **Nothing is exported** – Confirm the log groups have `targetResource.tagKey` set to one of `tagValues`. Groups that do not match are skipped. A run with no matches still succeeds and logs `ExportedCount` 0.
- **No notification** – Failure alarms are not created unless `failureDetection.enabled` is true or `failureDetection.alarmTopic` is set. Saturation alarms are not created unless `saturationDetection.enabled` is true. Alarms without a topic do not publish to SNS. A successful run does not notify.

## License

This project is licensed under the (Apache-2.0) License.
