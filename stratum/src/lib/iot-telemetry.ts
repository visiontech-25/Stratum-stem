import {
  liveSample,
  liveWidgetValue,
  type LiveDashboard,
  type LiveSample,
} from "./live-dashboard-contract";

/** Validate an entire published dashboard against one bounded device observation.
 * @param input Untrusted JSON value; only canonical numeric/boolean telemetry is accepted.
 * @param dashboard Exact reviewed bucket/metric definitions, never a caller-selected device topic.
 * @param nowMs Current UTC milliseconds; every configured metric must be present and less than 30 seconds old.
 * @param previous Last accepted observation, or null. Sequence and observation time must both increase.
 * @returns Exact allowlisted sample; throws on missing, extra, stale, repeated or invalid measurements.
 */
export function acceptIotSample(
  input: unknown,
  dashboard: LiveDashboard,
  nowMs: number,
  previous: LiveSample | null,
): LiveSample {
  const sample = liveSample.parse(input);
  if (
    !dashboard.widgets.every((widget) => liveWidgetValue(widget, sample, nowMs) !== null) ||
    (previous &&
      (sample.sequence <= previous.sequence ||
        Date.parse(sample.observedAt) <= Date.parse(previous.observedAt)))
  )
    throw new Error("IoT observation unavailable.");
  for (const [bucket, values] of Object.entries(sample.values)) {
    if (!dashboard.buckets.some((item) => item.key === bucket))
      throw new Error("IoT bucket unavailable.");
    for (const metric of Object.keys(values)) {
      if (!dashboard.widgets.some((widget) => widget.bucket === bucket && widget.metric === metric))
        throw new Error("IoT metric unavailable.");
    }
  }
  return sample;
}
