import { z } from "zod";
import { healthProbeBatch } from "../server/backend/contracts/health-probe";

/** Finite redacted audit purposes; unknown native operations belong only to other. */
export const auditPurpose = z.enum([
  "all",
  "content",
  "access",
  "customers",
  "inquiries",
  "security",
  "other",
]);
const id = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
// Preserve PostgreSQL microseconds as a string; JavaScript milliseconds must never become a keyset cursor.
const timestamp = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/)
  .refine((value) => Number.isFinite(Date.parse(value)));
export const auditCursor = z.strictObject({ id, recordedAt: timestamp });
/** Fixed signed CSRF preparation receipt, not an identity or audit admission. */
export const auditPreparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
/** Explicit bounded audit page command, not arbitrary SQL/search/export. */
export const auditReadCommand = z.strictObject({
  purpose: auditPurpose,
  before: auditCursor.nullable(),
});
/** Fixed audit selectors; optional visit windows are1..31 days with no identity, route detail or caller probe targets. */
export const auditRequest = z.union([
  auditReadCommand,
  z.strictObject({ kind: z.literal("overview") }),
  z.strictObject({ kind: z.literal("health") }),
  z.strictObject({ kind: z.literal("visits"), days: z.number().int().min(1).max(31) }),
]);
const probeInstant = z
  .string()
  .max(40)
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)));
/** Latest received four-check batch, not current uptime. Native capture time defines the 900-second stale boundary;
 * null batch/time means no measurement. The seven fixed downstream destinations remain explicitly unmeasured.
 */
export const auditHealth = z
  .strictObject({
    state: z.literal("health"),
    recordedAt: probeInstant,
    source: z.literal("operator_probe"),
    staleAfterSeconds: z.literal(900),
    batch: healthProbeBatch.nullable(),
    receivedAt: probeInstant.nullable(),
    unavailable: z.tuple([
      z.literal("protected_workflows"),
      z.literal("isolated_backend"),
      z.literal("payments"),
      z.literal("mqtt"),
      z.literal("notification_delivery"),
      z.literal("backup_restore_age"),
      z.literal("abuse_control"),
    ]),
  })
  .refine(
    (value) =>
      (value.batch === null) === (value.receivedAt === null) &&
      (value.receivedAt === null || Date.parse(value.receivedAt) <= Date.parse(value.recordedAt)) &&
      (value.batch === null ||
        value.batch.samples.every(
          (sample) => Date.parse(sample.observedAt) <= Date.parse(value.recordedAt) + 30000,
        )),
  );
const bytes = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,18})$/)
  .refine((value) => value.length < 19 || value <= "9223372036854775807");
const visitCount = z
  .string()
  .regex(/^(0|[1-9][0-9]{0,9})$/)
  .refine((value) => /^[0-9]{1,10}$/.test(value) && BigInt(value) <= 1000000000n);
const visitRow = z
  .strictObject({
    day: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((value) => {
        const instant = Date.parse(`${value}T00:00:00Z`);
        return Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 10) === value;
      }),
    route: z.enum([
      "home",
      "studio",
      "academy",
      "services",
      "courses",
      "proof",
      "contact",
      "visit",
      "demo",
      "legal",
    ]),
    classification: z.enum(["anonymous", "signed_in", "unknown"]),
    pageViews: visitCount,
    visitStarts: visitCount,
  })
  .refine(
    (value) =>
      /^[0-9]{1,10}$/.test(value.pageViews) &&
      /^[0-9]{1,10}$/.test(value.visitStarts) &&
      BigInt(value.pageViews) > 0n &&
      BigInt(value.visitStarts) <= BigInt(value.pageViews),
  );
/** Bounded current-cofounder aggregate, with explicit consent gaps and no count of unique people.
 * Empty rows mean no retained consented measurements. Decimal strings avoid floating-point count coercion.
 * Native reviewed retention caps the requested window. This contract enables no analytics UI or collection by itself.
 */
export const auditVisits = z
  .strictObject({
    state: z.literal("visits"),
    recordedAt: probeInstant,
    timezone: z.literal("Africa/Nairobi"),
    days: z.number().int().min(1).max(31),
    retentionDays: z.number().int().min(1).max(31),
    rows: z.array(visitRow).max(930),
    definition: z.literal("consented_tab_activity_windows"),
    classificationSource: z.literal("descriptive_only"),
    coverage: z.literal("opt_in_only"),
    uniquePeople: z.null(),
  })
  .refine(
    (value) =>
      Number.isFinite(Date.parse(value.recordedAt)) &&
      value.days <= value.retentionDays &&
      new Set(value.rows.map((row) => `${row.day}:${row.route}:${row.classification}`)).size ===
        value.rows.length &&
      value.rows.every((row) => {
        const currentDay = new Date(Date.parse(value.recordedAt) + 3 * 3600000)
          .toISOString()
          .slice(0, 10);
        const distance =
          (Date.parse(`${currentDay}T00:00:00Z`) - Date.parse(`${row.day}T00:00:00Z`)) / 86400000;
        return distance >= 0 && distance < value.days;
      }),
  );
const customerCount = z.number().int().min(0).max(100000);
/** Current retained onboarded records, with explicit native test separation and PostgreSQL disk sizes as integer-byte strings.
 * Counts exclude Auth-only identities. Optional lifecycle counts use native service closure, with active+closed
 * equal to the retained count separately for live/test records. Missing lifecycle remains unavailable; it never
 * establishes account activity, unique people, storage quota or provider health.
 */
const auditOverview = z
  .strictObject({
    state: z.literal("overview"),
    recordedAt: timestamp,
    customerDefinition: z.literal("retained_onboarded_records"),
    customerCount,
    testCustomerCount: customerCount,
    totalCustomerCount: customerCount,
    databaseBytes: bytes,
    customerTableBytes: bytes,
    lifecycle: z
      .strictObject({
        definition: z.literal("open_until_customer_service_closure"),
        activeCustomers: customerCount,
        closedCustomers: customerCount,
        activeTests: customerCount,
        closedTests: customerCount,
      })
      .optional(),
  })
  .refine(
    (value) =>
      value.customerCount + value.testCustomerCount === value.totalCustomerCount &&
      (!value.lifecycle ||
        (value.lifecycle.activeCustomers + value.lifecycle.closedCustomers ===
          value.customerCount &&
          value.lifecycle.activeTests + value.lifecycle.closedTests === value.testCustomerCount)),
  );
const auditEvent = z.strictObject({
  id,
  recordedAt: timestamp,
  purpose: auditPurpose.exclude(["all"]),
  operation: z.enum([
    "publication_change",
    "member_change",
    "invitation_change",
    "customer_change",
    "inquiry_change",
    "session_change",
    "other",
  ]),
  outcome: z.enum(["committed", "denied", "revoked"]),
});
/** Accepts redacted event pages with exact cursors, a bounded aggregate snapshot, or denial; never private account fields. */
export const auditReply = z.discriminatedUnion("state", [
  z
    .strictObject({
      state: z.literal("listed"),
      purpose: auditPurpose,
      events: z.array(auditEvent).max(30),
      next: auditCursor.nullable(),
    })
    .refine(
      (value) =>
        value.events.every(
          (row, index) =>
            (value.purpose === "all" || row.purpose === value.purpose) &&
            (!index ||
              row.recordedAt < value.events[index - 1].recordedAt ||
              (row.recordedAt === value.events[index - 1].recordedAt &&
                row.id < value.events[index - 1].id)),
        ) &&
        new Set(value.events.map((row) => row.id)).size === value.events.length &&
        (!value.next ||
          (value.events.length === 30 &&
            value.next.id === value.events[29].id &&
            value.next.recordedAt === value.events[29].recordedAt)),
    ),
  auditOverview,
  auditHealth,
  auditVisits,
  z.strictObject({ state: z.literal("visits_unavailable") }),
  z.strictObject({ state: z.literal("denied") }),
]);
/** Exact read command; before carries retained native timestamp precision and event identity. */
export type AuditReadCommand = z.infer<typeof auditReadCommand>;
/** One fixed cofounder read; aggregate selection carries no customer identifiers or arbitrary query dimensions. */
export type AuditRequest = z.infer<typeof auditRequest>;
/** Bounded public-to-the-authorized-viewer projection; no private target or Auth identity. */
export type AuditReply = z.infer<typeof auditReply>;
