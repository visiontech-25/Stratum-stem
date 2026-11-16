import { z } from "zod";

const id = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
const instant = z
  .string()
  .max(40)
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)));
const transportCategories = [
  "interrupted",
  "timeout",
  "transport_error",
  "certificate_expired",
  "certificate_not_yet_valid",
  "certificate_hostname",
  "certificate_untrusted",
] as const;
const httpProblems = new Set<string>([
  "http_unavailable",
  "receipt_invalid",
  ...transportCategories,
]);
const certificateProblems = new Set<string>([
  "certificate_evidence_unavailable",
  ...transportCategories,
]);
/** One trusted operator-probe sample. Durations are integer milliseconds, capped at 60 seconds;
 * only public/admin HTTP and certificate checks are supported. No URL, private payload or identity is accepted.
 * State/severity/category and certificate evidence must agree. A sample is evidence of this check only.
 */
export const healthProbeSample = z
  .strictObject({
    service: z.enum(["public", "admin"]),
    check: z.enum(["http_liveness", "tls_certificate"]),
    state: z.enum(["passed", "warning", "problem"]),
    severity: z.enum(["info", "warning", "error"]),
    category: z.enum([
      "route_responded",
      "http_unavailable",
      "receipt_invalid",
      "certificate_valid",
      "certificate_expiring",
      "certificate_evidence_unavailable",
      ...transportCategories,
    ]),
    correlationId: id,
    observedAt: instant,
    durationMs: z.number().int().min(0).max(60000),
    retryState: z.literal("not_retried"),
    certificateExpiresAt: instant.optional(),
    warningDays: z.literal(14).optional(),
  })
  .refine(
    (value) =>
      value.severity ===
        (value.state === "passed" ? "info" : value.state === "warning" ? "warning" : "error") &&
      (value.check === "http_liveness"
        ? value.certificateExpiresAt === undefined &&
          value.warningDays === undefined &&
          value.state !== "warning" &&
          (value.state === "passed"
            ? value.category === "route_responded"
            : httpProblems.has(value.category))
        : value.state === "problem"
          ? value.certificateExpiresAt === undefined &&
            value.warningDays === undefined &&
            certificateProblems.has(value.category)
          : value.certificateExpiresAt !== undefined &&
            value.warningDays === 14 &&
            Date.parse(value.certificateExpiresAt) > Date.parse(value.observedAt) &&
            (value.state === "warning"
              ? value.category === "certificate_expiring" &&
                Date.parse(value.certificateExpiresAt) - Date.parse(value.observedAt) <=
                  14 * 86400000
              : value.category === "certificate_valid" &&
                Date.parse(value.certificateExpiresAt) - Date.parse(value.observedAt) >
                  14 * 86400000)),
  );
/** One immutable four-check batch, identified for exact idempotent recovery. Duplicate check or correlation IDs deny parsing. */
export const healthProbeBatch = z
  .strictObject({ batchId: id, samples: z.array(healthProbeSample).length(4) })
  .refine(
    (value) =>
      new Set(value.samples.map((sample) => `${sample.service}:${sample.check}`)).size === 4 &&
      new Set(value.samples.map((sample) => sample.correlationId)).size === 4,
  );
/** Generic native receipt after a confirmed commit; a lost reply remains unknown and never triggers automatic probing or resending. */
export const healthProbeReceipt = z.strictObject({
  state: z.literal("recorded"),
  batchId: id,
  receivedAt: instant,
});
/** Sanitized operator measurements; they never authorize a customer, payment, device or protected workflow. */
export type HealthProbeBatch = z.infer<typeof healthProbeBatch>;
