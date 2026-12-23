import { ArnFormat, Duration, RemovalPolicy, Stack, TimeZone } from 'aws-cdk-lib';
import {
  CfnAlarm,
  ComparisonOperator,
  type Metric,
  Stats,
  TreatMissingData,
  Unit,
} from 'aws-cdk-lib/aws-cloudwatch';
import {
  Effect,
  ManagedPolicy,
  PolicyStatement,
  Role,
  ServicePrincipal,
} from 'aws-cdk-lib/aws-iam';
import {
  Alias,
  ApplicationLogLevel,
  Architecture,
  type IFunction,
  LoggingFormat,
  SystemLogLevel,
} from 'aws-cdk-lib/aws-lambda';
import {
  FilterPattern,
  type ILogGroup,
  LogGroup,
  MetricFilter,
  RetentionDays,
} from 'aws-cdk-lib/aws-logs';
import { type IBucket } from 'aws-cdk-lib/aws-s3';
import {
  Schedule,
  ScheduleExpression,
  ScheduleGroup,
  ScheduleTargetInput,
} from 'aws-cdk-lib/aws-scheduler';
import { LambdaInvoke } from 'aws-cdk-lib/aws-scheduler-targets';
import { type ITopic } from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';
import { LambdaFailureDetector } from 'lambda-failure-detector';
import { LambdaSaturationDetector } from 'lambda-saturation-detector';
import { ResourceCriteriaValidator, type ConstructResourceTagCriteria } from 'resource-criteria-validator';
import { S3SecureBucket, S3SecureBucketType } from 's3-secure-bucket';
import { LogArchiveFunction } from './funcs/log-archive-function';
import {
  DESTINATION_PREFIX_CHARACTERS,
  DESTINATION_PREFIX_TOKEN,
  DESTINATION_PREFIX_TOKENS,
  EXPORT_FAILURE_MODE_CONTINUE,
  EXPORT_FAILURE_MODE_FAIL_FAST,
  EXPORT_FAILURE_LOG_MESSAGE,
  EXPORTED_COUNT_FUNCTION_NAME_LOG_FIELD,
  EXPORTED_COUNT_LOG_FIELD,
  EXPORTED_COUNT_METRIC_NAME,
  EXPORTED_COUNT_METRIC_NAMESPACE,
  MAX_DESTINATION_PREFIX_LENGTH,
  MAX_EXPORT_SPAN_DAYS,
  MIN_EXPORT_END_OFFSET_DAYS,
  MIN_EXPORT_SPAN_DAYS,
} from './settings/consts';

/**
 * Failure-detection and notification settings for {@link CloudWatchLogsArchiver}.
 * Creates CloudWatch Alarms for Lambda errors and throttles, the export-failure log,
 * Scheduler delivery failures, and insufficient ExportedCount.
 * The construct never creates an SNS topic; pass {@link CloudWatchLogsArchiverFailureDetectionProps.alarmTopic}
 * to receive ALARM-state notifications.
 */
export interface CloudWatchLogsArchiverFailureDetectionProps {
  /**
   * When `true`, failure CloudWatch Alarms are created even without an alarm topic.
   * Specifying {@link CloudWatchLogsArchiverFailureDetectionProps.alarmTopic} also enables failure alarms.
   * @default false
   */
  readonly enabled?: boolean;
  /**
   * Existing SNS topic that receives failure ALARM-state notifications.
   * Specifying a topic also enables failure-alarm creation.
   * @default - no SNS notification
   */
  readonly alarmTopic?: ITopic;
  /**
   * Minimum successful export count expected per daily run.
   * The ExportedCount alarm fires when the metric is below this value, or when no
   * datapoint is emitted (the run did not complete).
   * Set to `0` to alarm only when the metric is missing.
   * @default 1
   */
  readonly minExportedCount?: number;
}

/**
 * Saturation-detection settings for {@link CloudWatchLogsArchiver}.
 * Creates p95 and p99 Duration alarms when the archive Lambda nears its timeout.
 * Alarms are created only when {@link CloudWatchLogsArchiverSaturationDetectionProps.enabled} is `true`.
 * The Duration alarms watch each invocation segment that is not suspended on a durable wait;
 * they do not measure the durable `executionTimeout`.
 * The construct never creates an SNS topic; pass {@link CloudWatchLogsArchiverSaturationDetectionProps.alarmTopic}
 * to receive ALARM-state notifications.
 */
export interface CloudWatchLogsArchiverSaturationDetectionProps {
  /**
   * When `true`, Duration saturation alarms are created.
   * Specifying {@link CloudWatchLogsArchiverSaturationDetectionProps.alarmTopic} alone does not enable saturation alarms.
   * @default false
   */
  readonly enabled?: boolean;
  /**
   * Existing SNS topic that receives saturation ALARM-state notifications.
   * @default - no SNS notification
   */
  readonly alarmTopic?: ITopic;
}

/**
 * What a daily run does when a log group export fails.
 * Either way the run ends with a Lambda error that names the failed log groups.
 */
export enum ExportFailureMode {
  /** Stop at the first failed log group. Later log groups are not exported in that run. */
  FAIL_FAST = 'FAIL_FAST',
  /** Export every remaining log group, then fail the run. */
  CONTINUE = 'CONTINUE',
}

/**
 * UTC calendar-day window, S3 key prefix, and failure handling for each export task.
 * Omitted properties keep yesterday, a one-day span, `{logGroup}/{yyyy}/{mm}/{dd}/`,
 * and {@link ExportFailureMode.FAIL_FAST}.
 * Each day is a separate CreateExportTask, oldest day first.
 * On the daily schedule, a span above one day exports overlapping days again.
 * CloudWatch Logs stores each task under its own task id, so those objects accumulate in the bucket.
 */
export interface LogExportOptions {
  /**
   * UTC calendar days before today that the window ends on.
   * `1` ends the window on yesterday.
   * @default 1
   */
  readonly endOffsetDays?: number;
  /**
   * Number of UTC calendar days to export, ending on the day selected by `endOffsetDays`.
   * Must be an integer from 1 to 31.
   * @default 1
   */
  readonly spanDays?: number;
  /**
   * S3 key prefix passed to CreateExportTask.
   * Tokens, each wrapped in curly braces: `logGroup`, `yyyy`, `mm`, and `dd`.
   * `logGroup` is the log group name with `/` replaced by `-`, one leading `-` removed,
   * and `.` replaced by `--`.
   * Other characters must be legal in a CreateExportTask destination prefix
   * (letters, digits, and `.` `-` `_` `/` `#`).
   * @default '{logGroup}/{yyyy}/{mm}/{dd}/'
   */
  readonly destinationPrefixTemplate?: string;
  /**
   * Whether a failed log group stops the run or the remaining log groups are still exported.
   * @default ExportFailureMode.FAIL_FAST
   */
  readonly failureMode?: ExportFailureMode;
}

/**
 * Props for creating a {@link CloudWatchLogsArchiver} construct.
 */
export interface CloudWatchLogsArchiverProps {
  /** Tag filter to identify which log groups to archive daily. */
  readonly targetResource: ConstructResourceTagCriteria;
  /**
   * Failure alarms for Lambda errors and throttles, the export-failure log,
   * Scheduler delivery failures, and insufficient ExportedCount.
   * Omit to skip alarm creation. Alarms are created when `enabled` is true or
   * {@link CloudWatchLogsArchiverFailureDetectionProps.alarmTopic} is set.
   * @default - failure alarms are not created
   */
  readonly failureDetection?: CloudWatchLogsArchiverFailureDetectionProps;
  /**
   * Duration saturation alarms for the archive Lambda.
   * Created only when `enabled` is true. The Duration alarms watch each invocation
   * segment that is not suspended on a durable wait; they do not measure the durable
   * `executionTimeout`.
   * @default - saturation alarms are not created
   */
  readonly saturationDetection?: CloudWatchLogsArchiverSaturationDetectionProps;
  /**
   * Export window, S3 key prefix, and failure handling. Omit to export the previous UTC day under
   * `{logGroup}/{yyyy}/{mm}/{dd}/` and stop at the first failed log group.
   * @default - previous UTC day, one day, default prefix, FAIL_FAST
   */
  readonly logExport?: LogExportOptions;
  /**
   * Existing S3 bucket that receives the exported log objects.
   * Use this for an archive bucket that already exists, or for a bucket shared across the organization.
   * The bucket policy must already allow CloudWatch Logs export tasks in this account and region
   * (`s3:GetBucketAcl` and `s3:PutObject` from `logs.<region>.amazonaws.com`).
   * This construct does not change that policy.
   * @default - a new {@link S3SecureBucket} with `CLOUD_WATCH_LOG_ARCHIVE_BUCKET`
   */
  readonly logArchiveBucket?: IBucket;
}

/** Default minimum successful exports per daily run. */
const DEFAULT_MIN_EXPORTED_COUNT = 1;

/** Invocation timeout. Duration saturation alarms use this same value. */
const FUNCTION_TIMEOUT = Duration.minutes(15);

/** p95 Duration alarm fires at this fraction of {@link FUNCTION_TIMEOUT}. */
const DURATION_P95_TIMEOUT_RATIO = 0.8;

/** p99 Duration alarm fires at this fraction of {@link FUNCTION_TIMEOUT}. */
const DURATION_P99_TIMEOUT_RATIO = 0.9;

/**
 * Log failures this construct asks {@link LambdaFailureDetector} to alarm on.
 * Platform Errors and Throttles are added by the detector itself.
 */
const ARCHIVER_EXPORT_FAILED_FILTER = Object.freeze({
  id: 'ExportFailed',
  filterPattern: FilterPattern.literal(`"${EXPORT_FAILURE_LOG_MESSAGE}"`),
  metricNamespace: EXPORTED_COUNT_METRIC_NAMESPACE,
  metricName: 'ExportFailed',
} as const);

const ARCHIVER_LOG_FILTERS = Object.freeze([
  ARCHIVER_EXPORT_FAILED_FILTER,
] as const);

/**
 * Options for {@link CloudWatchLogsArchiver.addFailureAlarm}.
 */
interface AddFailureAlarmOptions {
  /** Human-readable alarm description shown in CloudWatch and SNS. */
  readonly alarmDescription: string;
  /** How the metric is compared to {@link AddFailureAlarmOptions.threshold}. */
  readonly comparisonOperator: ComparisonOperator;
  /** Optional SNS topic that receives ALARM-state notifications. */
  readonly alarmTopic?: ITopic;
  /** Alarm threshold. */
  readonly threshold: number;
  /** How missing datapoints are treated. */
  readonly treatMissingData: TreatMissingData;
}

/**
 * Inputs for {@link CloudWatchLogsArchiver.addFailureAlarms}.
 */
interface AddFailureAlarmsParams {
  readonly lambdaFunction: IFunction;
  readonly lambdaLogGroup: ILogGroup;
  readonly minExportedCount: number;
  readonly alarmTopic?: ITopic;
  readonly scheduleGroup: ScheduleGroup;
}

/** Scheduler payload fields included only when the caller set them. */
interface ScheduleExportInput {
  /** UTC days before today that the window ends on. */
  readonly EndOffsetDays?: number;
  /** Number of UTC calendar days in the window. */
  readonly SpanDays?: number;
  /** Destination prefix template. */
  readonly DestinationPrefixTemplate?: string;
  /** `FAIL_FAST` or `CONTINUE`. */
  readonly FailureMode?: string;
}

/** Scheduler `FailureMode` value for each public {@link ExportFailureMode}. */
const SCHEDULE_FAILURE_MODES: Record<ExportFailureMode, string> = Object.freeze({
  [ExportFailureMode.FAIL_FAST]: EXPORT_FAILURE_MODE_FAIL_FAST,
  [ExportFailureMode.CONTINUE]: EXPORT_FAILURE_MODE_CONTINUE,
});

const DESTINATION_PREFIX_PATTERN = new RegExp(`^[${DESTINATION_PREFIX_CHARACTERS}]+$`);
const DESTINATION_PREFIX_LITERAL_PATTERN = new RegExp(`^[${DESTINATION_PREFIX_CHARACTERS}]*$`);
const KNOWN_DESTINATION_PREFIX_TOKENS = new Set<string>(DESTINATION_PREFIX_TOKENS);
const KNOWN_DESTINATION_PREFIX_TOKEN_PATTERN = new RegExp(
  DESTINATION_PREFIX_TOKENS.map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'),
  'g',
);
const BRACED_TOKEN_PATTERN = /\{[^{}]*\}/g;

/**
 * Whether failure CloudWatch Alarms should be created.
 * Alarms are created when `enabled` is true, or when an alarm topic is provided.
 *
 * @param failureDetection - Optional failure-detection configuration from construct props.
 * @returns `true` when failure alarms should be created.
 */
export const isFailureDetectionEnabled = (failureDetection: {
  readonly enabled?: boolean;
  readonly alarmTopic?: object;
} | undefined): boolean => {
  if (failureDetection === undefined) {
    return false;
  }
  if (failureDetection.enabled === true) {
    return true;
  }
  return failureDetection.alarmTopic !== undefined;
};

/**
 * Maps a CloudWatch Metric dimension hash to CfnAlarm dimension properties.
 * String values are passed through; non-string values are CDK tokens used as dimension values.
 *
 * @param dimensions - Metric dimension map, or `undefined` when the metric has none.
 * @returns CfnAlarm dimensions, or `undefined` when there are no dimensions to emit.
 */
export const toCfnAlarmDimensions = (
  dimensions: { readonly [name: string]: unknown } | undefined,
): CfnAlarm.DimensionProperty[] | undefined => {
  if (dimensions === undefined) {
    return undefined;
  }
  const names = Object.keys(dimensions);
  if (names.length === 0) {
    return undefined;
  }
  return names.map((name) => {
    const value = dimensions[name];
    if (typeof value === 'string') {
      return { name, value };
    }
    // CDK tokens are objects at synth time and resolve to strings in CloudFormation.
    return { name, value: value as string };
  });
};

/**
 * Rejects an end offset that is not an integer of at least the configured minimum.
 *
 * @param value - `logExport.endOffsetDays`.
 * @throws Error when the value is not an allowed integer. CDK synth surfaces this as a construct error.
 */
const assertExportEndOffsetDays = (value: number): void => {
  if (Number.isInteger(value) && value >= MIN_EXPORT_END_OFFSET_DAYS) {
    return;
  }
  throw new Error(
    `logExport.endOffsetDays must be an integer greater than or equal to ${MIN_EXPORT_END_OFFSET_DAYS}.`,
  );
};

/**
 * Rejects a span that is not an integer within the configured minimum and maximum.
 *
 * @param value - `logExport.spanDays`.
 * @throws Error when the value is outside the allowed range.
 */
const assertExportSpanDays = (value: number): void => {
  if (Number.isInteger(value) && value >= MIN_EXPORT_SPAN_DAYS && value <= MAX_EXPORT_SPAN_DAYS) {
    return;
  }
  throw new Error(
    `logExport.spanDays must be an integer from ${MIN_EXPORT_SPAN_DAYS} to ${MAX_EXPORT_SPAN_DAYS}.`,
  );
};

/**
 * Rejects a prefix template that cannot produce a CreateExportTask destination prefix.
 * Uses the same character set and token list as the Lambda, with a short sample log group name.
 *
 * @param template - `logExport.destinationPrefixTemplate`.
 * @throws Error when the template is empty, has an unknown token, or cannot meet the prefix limits.
 */
const assertDestinationPrefixTemplate = (template: string): void => {
  if (template.length === 0) {
    throw new Error('logExport.destinationPrefixTemplate must not be empty.');
  }

  const unsupported = template.match(BRACED_TOKEN_PATTERN)?.find((token) => !KNOWN_DESTINATION_PREFIX_TOKENS.has(token));
  if (unsupported !== undefined) {
    throw new Error(`logExport.destinationPrefixTemplate contains unsupported token ${unsupported}.`);
  }

  const literals = template.replace(KNOWN_DESTINATION_PREFIX_TOKEN_PATTERN, '');
  if (!DESTINATION_PREFIX_LITERAL_PATTERN.test(literals)) {
    throw new Error(
      'logExport.destinationPrefixTemplate contains characters that CreateExportTask destinationPrefix rejects.',
    );
  }

  const sample = template
    .replaceAll(DESTINATION_PREFIX_TOKEN.LOG_GROUP, 'a')
    .replaceAll(DESTINATION_PREFIX_TOKEN.YEAR, '2026')
    .replaceAll(DESTINATION_PREFIX_TOKEN.MONTH, '01')
    .replaceAll(DESTINATION_PREFIX_TOKEN.DAY, '01');
  if (sample.length > MAX_DESTINATION_PREFIX_LENGTH || !DESTINATION_PREFIX_PATTERN.test(sample)) {
    throw new Error('logExport.destinationPrefixTemplate exceeds the CreateExportTask destinationPrefix limits.');
  }
};

/**
 * Validates `logExport` and returns only the fields the caller set, for the scheduler input.
 * An omitted or empty options object returns `undefined` so the Lambda keeps its defaults
 * and the synthesized schedule input stays unchanged.
 *
 * @param logExport - Construct prop, if provided.
 * @returns Partial export payload, or `undefined` when nothing was set.
 * @throws Error when a set field fails validation.
 */
const toScheduleExportInput = (logExport: LogExportOptions | undefined): ScheduleExportInput | undefined => {
  if (logExport === undefined) {
    return undefined;
  }
  if (logExport.endOffsetDays !== undefined) {
    assertExportEndOffsetDays(logExport.endOffsetDays);
  }
  if (logExport.spanDays !== undefined) {
    assertExportSpanDays(logExport.spanDays);
  }
  if (logExport.destinationPrefixTemplate !== undefined) {
    assertDestinationPrefixTemplate(logExport.destinationPrefixTemplate);
  }

  const input: ScheduleExportInput = {
    ...(logExport.endOffsetDays === undefined ? {} : { EndOffsetDays: logExport.endOffsetDays }),
    ...(logExport.spanDays === undefined ? {} : { SpanDays: logExport.spanDays }),
    ...(logExport.destinationPrefixTemplate === undefined
      ? {}
      : { DestinationPrefixTemplate: logExport.destinationPrefixTemplate }),
    ...(logExport.failureMode === undefined
      ? {}
      : { FailureMode: SCHEDULE_FAILURE_MODES[logExport.failureMode] }),
  };
  if (Object.keys(input).length === 0) {
    return undefined;
  }
  return input;
};

/**
 * CDK construct that sets up archiving of CloudWatch Logs to S3.
 * Creates a durable Lambda function and an EventBridge Scheduler
 * that invokes the function daily to export tagged log groups to S3.
 * By default the construct also creates an S3 archive bucket.
 * Pass {@link CloudWatchLogsArchiverProps.logArchiveBucket} to export to an existing bucket instead.
 * By default each run exports the previous UTC calendar day and stops at the first failed log group.
 * {@link LogExportOptions} can change that window, the S3 key prefix, and whether later groups are still exported.
 * Optional failure alarms cover Lambda errors and throttles, the export-failure log, Scheduler delivery failures,
 * and insufficient ExportedCount. Optional saturation alarms watch Duration as the function nears its timeout.
 * Pass an existing SNS topic to receive notifications.
 */
export class CloudWatchLogsArchiver extends Construct {
  /**
   * Creates a CloudWatch Logs archive solution.
   *
   * @param scope - Parent construct (e.g. Stack).
   * @param id - Construct ID.
   * @param props - Tag filter for target log groups, plus optional archive bucket, export window, failure detection, and saturation detection.
   */
  constructor(scope: Construct, id: string, props: CloudWatchLogsArchiverProps) {
    super(scope, id);

    ResourceCriteriaValidator.assertTagCriteria(props.targetResource, {
      propPath: 'targetResource',
    });

    const exportInput = toScheduleExportInput(props.logExport);

    const logArchiveBucket = props.logArchiveBucket ?? new S3SecureBucket(this, 'LogArchiveBucket', {
      bucketType: S3SecureBucketType.CLOUD_WATCH_LOG_ARCHIVE_BUCKET,
    });

    const lambdaLogGroup = new LogGroup(this, 'LambdaFunctionLogGroup', {
      retention: RetentionDays.THREE_MONTHS,
      removalPolicy: RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE,
    });

    const logArchiveFunction = new LogArchiveFunction(this, 'LogArchiveFunction', {
      description: 'A function to archive logs s3 bucket from CloudWatch Logs.',
      architecture: Architecture.ARM_64,
      timeout: FUNCTION_TIMEOUT,
      memorySize: 512,
      durableConfig: {
        executionTimeout: Duration.hours(2),
        retentionPeriod: Duration.days(1),
      },
      environment: {
        BUCKET_NAME: logArchiveBucket.bucketName,
      },
      role: new Role(this, 'LambdaExecutionRole', {
        description: 'daily CloudWatch Logs archive lambda exec role.',
        assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
        managedPolicies: [
          ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
          ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicDurableExecutionRolePolicy'),
        ],
      }),
      logGroup: lambdaLogGroup,
      loggingFormat: LoggingFormat.JSON,
      systemLogLevelV2: SystemLogLevel.INFO,
      applicationLogLevelV2: ApplicationLogLevel.INFO,
    });
    logArchiveFunction.addToRolePolicy(new PolicyStatement({
      sid: 'LogArchiveBucketAccess',
      effect: Effect.ALLOW,
      actions: [
        's3:GetBucketAcl',
        's3:PutObject',
      ],
      resources: [
        logArchiveBucket.bucketArn,
        logArchiveBucket.bucketArn + '/*',
      ],
    }));
    logArchiveFunction.addToRolePolicy(new PolicyStatement({
      sid: 'ResourceGroupsTaggingGetResources',
      effect: Effect.ALLOW,
      actions: ['tag:GetResources'],
      resources: ['*'],
    }));
    logArchiveFunction.addToRolePolicy(new PolicyStatement({
      sid: 'CloudWatchLogsExport',
      effect: Effect.ALLOW,
      actions: [
        'logs:CreateExportTask',
        'logs:DescribeExportTasks',
      ],
      resources: ['*'],
    }));

    // https://docs.aws.amazon.com/lambda/latest/dg/durable-getting-started-iac.html
    const logArchiveFunctionAlias = new Alias(this, 'LogArchiveFunctionAlias', {
      aliasName: 'live',
      version: logArchiveFunction.currentVersion,
    });

    const scheduleGroup = new ScheduleGroup(this, 'LogArchiveScheduleGroup', {
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // Schedule (Durable Functions: Lambda performs tag lookup, export, and status waits in one run)
    new Schedule(this, 'LogArchiveSchedule', {
      description: 'daily CloudWatch Logs archive schedule',
      enabled: true,
      scheduleGroup,
      schedule: ScheduleExpression.cron({
        minute: '1',
        hour: '13',
        timeZone: TimeZone.ETC_UTC,
      }),
      target: new LambdaInvoke(logArchiveFunctionAlias, {
        input: ScheduleTargetInput.fromObject({
          Params: {
            TagKey: props.targetResource.tagKey,
            TagValues: props.targetResource.tagValues,
            ...(exportInput === undefined ? {} : { Export: exportInput }),
          },
        }),
      }),
    });

    const grantedAlarmTopicArns = new Set<string>();

    if (isFailureDetectionEnabled(props.failureDetection)) {
      const alarmTopic = props.failureDetection?.alarmTopic;
      if (alarmTopic !== undefined) {
        this.grantAlarmTopicPublish(alarmTopic, grantedAlarmTopicArns);
      }

      this.addFailureAlarms({
        lambdaFunction: logArchiveFunction,
        lambdaLogGroup,
        minExportedCount: props.failureDetection?.minExportedCount ?? DEFAULT_MIN_EXPORTED_COUNT,
        alarmTopic,
        scheduleGroup,
      });
    }

    if (props.saturationDetection?.enabled === true) {
      const alarmTopic = props.saturationDetection.alarmTopic;
      if (alarmTopic !== undefined) {
        this.grantAlarmTopicPublish(alarmTopic, grantedAlarmTopicArns);
      }

      new LambdaSaturationDetector(this, 'SaturationDetector', {
        lambdaFunction: logArchiveFunction,
        alarmTopic,
        durationNearTimeout: {
          timeout: FUNCTION_TIMEOUT,
          p95Ratio: DURATION_P95_TIMEOUT_RATIO,
          p99Ratio: DURATION_P99_TIMEOUT_RATIO,
        },
      });
    }
  }

  /**
   * Allows CloudWatch Alarms in this account to publish to the given SNS topic.
   * Grants a topic once when failure detection and saturation detection share it.
   */
  private grantAlarmTopicPublish(topic: ITopic, grantedAlarmTopicArns: Set<string>): void {
    if (grantedAlarmTopicArns.has(topic.topicArn)) {
      return;
    }
    grantedAlarmTopicArns.add(topic.topicArn);
    topic.addToResourcePolicy(new PolicyStatement({
      sid: 'AllowCloudWatchAlarmsPublish',
      effect: Effect.ALLOW,
      principals: [new ServicePrincipal('cloudwatch.amazonaws.com')],
      actions: ['sns:Publish'],
      resources: [topic.topicArn],
      conditions: {
        ArnLike: {
          'aws:SourceArn': Stack.of(this).formatArn({
            service: 'cloudwatch',
            resource: 'alarm',
            resourceName: '*',
            arnFormat: ArnFormat.COLON_RESOURCE_NAME,
          }),
        },
        StringEquals: {
          'aws:SourceAccount': Stack.of(this).account,
        },
      },
    }));
  }

  /**
   * Wires failure detection for the archive Lambda, Scheduler delivery failures,
   * and insufficient ExportedCount. Publishes to SNS when a topic is provided.
   */
  private addFailureAlarms(params: AddFailureAlarmsParams): void {
    const { lambdaFunction, lambdaLogGroup, minExportedCount, alarmTopic, scheduleGroup } = params;

    // Platform Errors and Throttles, plus the export-failure log, come from the detector.
    new LambdaFailureDetector(this, 'FailureDetector', {
      lambdaFunction,
      logGroup: lambdaLogGroup,
      topic: alarmTopic,
      logFailureFilters: [...ARCHIVER_LOG_FILTERS],
    });

    this.addFailureAlarm(
      'SchedulerTargetErrorsAlarm',
      scheduleGroup.metricTargetErrors({
        period: Duration.minutes(5),
        statistic: Stats.SUM,
      }),
      {
        alarmDescription: 'EventBridge Scheduler target returned an error invoking the archive Lambda.',
        comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        alarmTopic,
        threshold: 1,
        treatMissingData: TreatMissingData.NOT_BREACHING,
      },
    );

    this.addFailureAlarm(
      'SchedulerDroppedInvocationsAlarm',
      scheduleGroup.metricDropped({
        period: Duration.minutes(5),
        statistic: Stats.SUM,
      }),
      {
        alarmDescription: 'EventBridge Scheduler dropped archive invocations after exhausting retries.',
        comparisonOperator: ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        alarmTopic,
        threshold: 1,
        treatMissingData: TreatMissingData.NOT_BREACHING,
      },
    );

    const exportedCountMetricFilter = new MetricFilter(this, 'ExportedCountMetricFilter', {
      logGroup: lambdaLogGroup,
      metricNamespace: EXPORTED_COUNT_METRIC_NAMESPACE,
      metricName: EXPORTED_COUNT_METRIC_NAME,
      filterPattern: FilterPattern.all(
        FilterPattern.exists(`$.message.${EXPORTED_COUNT_LOG_FIELD}`),
        FilterPattern.exists(`$.message.${EXPORTED_COUNT_FUNCTION_NAME_LOG_FIELD}`),
      ),
      metricValue: `$.message.${EXPORTED_COUNT_LOG_FIELD}`,
      dimensions: {
        FunctionName: `$.message.${EXPORTED_COUNT_FUNCTION_NAME_LOG_FIELD}`,
      },
      unit: Unit.COUNT,
    });

    this.addFailureAlarm(
      'ExportedCountAlarm',
      exportedCountMetricFilter.metric({
        period: Duration.days(1),
        statistic: Stats.MAXIMUM,
        dimensionsMap: {
          FunctionName: lambdaFunction.functionName,
        },
      }),
      {
        alarmDescription:
          `CloudWatch Logs Archiver ExportedCount is below ${minExportedCount}, or the daily run did not emit a datapoint.`,
        comparisonOperator: ComparisonOperator.LESS_THAN_THRESHOLD,
        alarmTopic,
        threshold: minExportedCount,
        treatMissingData: TreatMissingData.BREACHING,
      },
    );
  }

  /**
   * Creates a failure CloudWatch Alarm. When a topic is provided, ALARM state publishes to SNS.
   */
  private addFailureAlarm(id: string, metric: Metric, options: AddFailureAlarmOptions): void {
    const alarmActions = options.alarmTopic === undefined
      ? undefined
      : [options.alarmTopic.topicArn];

    new CfnAlarm(this, id, {
      alarmActions,
      alarmDescription: options.alarmDescription,
      comparisonOperator: options.comparisonOperator,
      dimensions: toCfnAlarmDimensions(metric.dimensions),
      evaluationPeriods: 1,
      metricName: metric.metricName,
      namespace: metric.namespace,
      period: metric.period.toSeconds(),
      statistic: metric.statistic,
      threshold: options.threshold,
      treatMissingData: options.treatMissingData,
    });
  }
}
