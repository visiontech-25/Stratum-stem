import { z } from "zod";

const key = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
const label = z
  .string()
  .min(1)
  .max(60)
  .refine((value) => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value));
const bound = z.number().finite().min(-1e9).max(1e9);

/** Public display definition for one supervised showcase; no connection, credential or control authority.
 * Up to four named buckets group twelve widgets. Metric keys select exact payload fields, never topics.
 * Gauge bounds are finite increasing values in the displayed unit; other widgets have null bounds.
 * Status widgets accept booleans only and have no unit. Invalid or ambiguous bindings are rejected.
 */
export const liveDashboard = z
  .strictObject({
    buckets: z.array(z.strictObject({ key, label })).min(1).max(4),
    widgets: z
      .array(
        z
          .strictObject({
            key,
            label,
            bucket: key,
            metric: key,
            display: z.enum(["value", "gauge", "status"]),
            unit: z
              .string()
              .max(12)
              .refine((value) => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value)),
            minimum: bound.nullable(),
            maximum: bound.nullable(),
          })
          .refine((widget) =>
            widget.display === "gauge"
              ? widget.minimum !== null &&
                widget.maximum !== null &&
                widget.minimum < widget.maximum
              : widget.minimum === null &&
                widget.maximum === null &&
                (widget.display !== "status" || widget.unit === ""),
          ),
      )
      .min(1)
      .max(12),
  })
  .refine(
    (value) =>
      new Set(value.buckets.map((bucket) => bucket.key)).size === value.buckets.length &&
      new Set(value.widgets.map((widget) => widget.key)).size === value.widgets.length &&
      value.widgets.every((widget) =>
        value.buckets.some((bucket) => bucket.key === widget.bucket),
      ) &&
      value.widgets.every((widget) =>
        value.widgets.every(
          (other) =>
            widget.bucket !== other.bucket ||
            widget.metric !== other.metric ||
            ((widget.display === "status") === (other.display === "status") &&
              widget.unit === other.unit),
        ),
      ),
  );

/** Validated admin-authored, intentionally public display configuration. */
export type LiveDashboard = z.infer<typeof liveDashboard>;

/** One device sample: actual UTC observation time, exact sequence and bounded named bucket values.
 * Duplicate/out-of-order delivery must not refresh freshness. No arbitrary JSON or text telemetry is accepted.
 */
export const liveSample = z.strictObject({
  observedAt: z.string().datetime({ offset: true }),
  sequence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  values: z
    .record(
      key,
      z
        .record(key, z.union([bound, z.boolean()]))
        .refine((value) => Object.keys(value).length <= 12),
    )
    .refine((value) => Object.keys(value).length <= 4),
});

/** Numeric/boolean sample accepted at the MQTT boundary; missing metrics stay unavailable. */
export type LiveSample = z.infer<typeof liveSample>;

/** Resolve a widget only from a fresh observation (0–30 seconds old); reject wrong types and out-of-range values.
 * @param widget Validated widget with declared units and optional gauge bounds.
 * @param sample Validated device observation, or null while disconnected/unconfigured.
 * @param nowMs Current UTC milliseconds. Nonfinite clocks and future observations return null.
 * @returns Actual bounded number/boolean, or null; never a fabricated zero or retained stale reading.
 */
export function liveWidgetValue(
  widget: LiveDashboard["widgets"][number],
  sample: LiveSample | null,
  nowMs: number,
): number | boolean | null {
  if (!sample || !Number.isFinite(nowMs)) return null;
  const age = nowMs - Date.parse(sample.observedAt);
  if (!Number.isFinite(age) || age < 0 || age >= 30000) return null;
  if (!Object.hasOwn(sample.values, widget.bucket)) return null;
  const bucket = sample.values[widget.bucket];
  if (!Object.hasOwn(bucket, widget.metric)) return null;
  const value = bucket[widget.metric];
  if (widget.display === "status") return typeof value === "boolean" ? value : null;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (widget.display === "gauge" && (value < widget.minimum! || value > widget.maximum!))
    return null;
  return value;
}
