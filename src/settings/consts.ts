/**
 * Values shared by the construct and the Lambda.
 * Validation that throws lives next to each caller; this module only holds the agreed values.
 */

/** UTC days before today that the export window ends on when `endOffsetDays` is omitted. */
export const DEFAULT_EXPORT_END_OFFSET_DAYS = 1;

/** Smallest accepted `endOffsetDays`. `1` ends the window on yesterday. */
export const MIN_EXPORT_END_OFFSET_DAYS = 1;

/** UTC calendar days exported when `spanDays` is omitted. */
export const DEFAULT_EXPORT_SPAN_DAYS = 1;

/** Smallest accepted `spanDays`. */
export const MIN_EXPORT_SPAN_DAYS = 1;

/**
 * Largest accepted `spanDays`.
 * Keeps a daily run from scheduling more CreateExportTask calls than the durable timeout can finish.
 */
export const MAX_EXPORT_SPAN_DAYS = 31;

/**
 * Maximum seconds to wait for one CreateExportTask to leave `RUNNING` or `PENDING`.
 * Matches the durable `executionTimeout` of 2 hours.
 */
export const EXPORT_TASK_WAIT_MAX_SECONDS = 2 * 60 * 60;

/** Token strings a destination prefix template may contain. */
export const DESTINATION_PREFIX_TOKEN = Object.freeze({
  LOG_GROUP: '{logGroup}',
  YEAR: '{yyyy}',
  MONTH: '{mm}',
  DAY: '{dd}',
} as const);

/** Ordered list of {@link DESTINATION_PREFIX_TOKEN} values. */
export const DESTINATION_PREFIX_TOKENS = Object.freeze([
  DESTINATION_PREFIX_TOKEN.LOG_GROUP,
  DESTINATION_PREFIX_TOKEN.YEAR,
  DESTINATION_PREFIX_TOKEN.MONTH,
  DESTINATION_PREFIX_TOKEN.DAY,
] as const);

/**
 * Default S3 key prefix: sanitized log group, then UTC year, month, and day.
 * Example: `example-log-group/2026/07/16/`.
 */
export const DEFAULT_DESTINATION_PREFIX_TEMPLATE =
  `${DESTINATION_PREFIX_TOKEN.LOG_GROUP}/${DESTINATION_PREFIX_TOKEN.YEAR}/${DESTINATION_PREFIX_TOKEN.MONTH}/${DESTINATION_PREFIX_TOKEN.DAY}/`;

/**
 * Characters CreateExportTask accepts in `destinationPrefix`.
 * The pattern is `[-./_#A-Za-z0-9]`, matching the CloudWatch Logs API.
 */
export const DESTINATION_PREFIX_CHARACTERS = '-./_#A-Za-z0-9';

/** Maximum length of a CreateExportTask `destinationPrefix`. */
export const MAX_DESTINATION_PREFIX_LENGTH = 512;

/** `FailureMode` that stops the run at the first failed log group. Used when the field is omitted. */
export const EXPORT_FAILURE_MODE_FAIL_FAST = 'FAIL_FAST';

/** `FailureMode` that keeps exporting the remaining log groups after a failure. */
export const EXPORT_FAILURE_MODE_CONTINUE = 'CONTINUE';

/** `FailureMode` values the scheduler input may carry. */
export const EXPORT_FAILURE_MODES = Object.freeze([
  EXPORT_FAILURE_MODE_FAIL_FAST,
  EXPORT_FAILURE_MODE_CONTINUE,
] as const);

/** One of {@link EXPORT_FAILURE_MODES}. */
export type ExportFailureModeValue = typeof EXPORT_FAILURE_MODES[number];

/**
 * CloudWatch metric namespace for archiver operational metrics.
 * The construct's metric filter and the Lambda log must use this same namespace.
 */
export const EXPORTED_COUNT_METRIC_NAMESPACE = 'CloudWatchLogsArchiver';

/**
 * CloudWatch metric name for the number of log groups exported in a run.
 * The construct's metric filter and the Lambda log must use this same name.
 */
export const EXPORTED_COUNT_METRIC_NAME = 'ExportedCount';

/**
 * JSON field on the Lambda structured `message` object that holds the export count.
 * Metric Filter path is `$.message.exportedCount`.
 */
export const EXPORTED_COUNT_LOG_FIELD = 'exportedCount';

/**
 * JSON field on the Lambda structured `message` object that holds the function name dimension.
 * Metric Filter path is `$.message.functionName`.
 */
export const EXPORTED_COUNT_FUNCTION_NAME_LOG_FIELD = 'functionName';

/**
 * Durable logger message emitted when one or more log group exports fail.
 * The construct's log metric filter matches this phrase.
 */
export const EXPORT_FAILURE_LOG_MESSAGE = 'Log archiver completed with export failures';
