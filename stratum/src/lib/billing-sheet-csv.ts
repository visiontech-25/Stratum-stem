import {
  validateBillingSheetRead,
  type BillingSheetRead,
  type BillingSheetReply,
} from "./billing-contract";

type Export = Extract<BillingSheetReply, { state: "sheet_export" }>;
const columns = [
  "row_type",
  "agreement_or_cost_reference",
  "current_account_name_not_verified_payer",
  "recorded_method",
  "agreement_status",
  "evidence_state",
  "actual_at_iso",
  "recorded_or_verified_at_iso",
  "transaction_reference",
  "currency",
  "amount_minor",
  "amount_kes",
  "actual_at_in_date_scope",
  "cost_category",
  "cost_version",
  "scope_key",
  "scope_value",
];
function quote(value: string, numeric = false): string {
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
  // Quoting alone does not stop spreadsheet execution. Guard leading whitespace/invisible prefixes too.
  const safe =
    !numeric && (/^[\s​-‏‪-‮⁠-⁯﻿]*[=+@-]/u.test(clean) || /^[0-9]+$/.test(clean))
      ? `'${clean}`
      : clean;
  return `"${safe.replaceAll('"', '""')}"`;
}
function decimal(value: string): string {
  const amount = BigInt(value),
    absolute = amount < 0n ? -amount : amount;
  return `${amount < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}
/** Produces a private, UTF-8-BOM/CRLF Excel-compatible CSV from an independently validated complete native export.
 * @param candidate Strict single-statement export, at most 10,000 agreements and 10,000 latest costs; never a visible page.
 * @param read Exact captured export filter. Scope, ordering, counts and all totals are revalidated before output.
 * @returns CSV with explicit scope/coverage, separate original collections/completed refunds and date-only costs.
 * @throws Error for malformed/incomplete evidence or output exceeding 2 MiB. Never initiates payment/refund or persists data.
 * @remarks Unrecorded values stay empty, not zero; full retained events may fall outside the requested date scope.
 * All text is quoted/formula-neutralized; exact validated monetary cells remain numeric. Spreadsheet software may still round
 * long references unless imported as Text. A downloaded private file cannot be revoked by logout or presentation clearing.
 */
export function billingSheetCsv(
  candidate: unknown,
  read: Extract<BillingSheetRead, { kind: "sheet_export" }>,
): string {
  const parsed = validateBillingSheetRead(candidate, read);
  if (parsed.state !== "sheet_export") throw new Error("Complete private export unavailable.");
  const report: Export = parsed,
    encoder = new TextEncoder(),
    rows: string[] = [columns.map((value) => quote(value)).join(",")];
  // Count BOM, escaped UTF-8 fields and every CRLF before retaining another row; never return a truncated file.
  let outputBytes = encoder.encode(`﻿${rows[0]}\r\n`).byteLength;
  function row(values: string[], numeric: number[] = []) {
    if (values.length !== columns.length) throw new Error("CSV column mismatch.");
    const line = values.map((value, index) => quote(value, numeric.includes(index))).join(",");
    outputBytes += encoder.encode(`${line}\r\n`).byteLength;
    if (outputBytes > 2_097_152)
      throw new Error("Complete CSV exceeds byte budget; narrow date scope.");
    rows.push(line);
  }
  function metadata(key: string, value: string) {
    row(["scope", "", "", "", "", "", "", "", "", "", "", "", "", "", "", key, value]);
  }
  metadata("snapshot", report.snapshot);
  metadata("as_of_request_iso", report.asOf);
  metadata("from_inclusive_iso", report.filter.from);
  metadata("to_exclusive_iso", report.filter.to);
  metadata("display_timezone_not_date_boundary", report.filter.timezone);
  metadata("method_filter", report.filter.method ?? "all");
  metadata("status_filter", report.filter.status ?? "all");
  metadata(
    "cost_scope",
    "Date only; latest retained versions, regardless of payment method/status filters.",
  );
  metadata(
    "coverage",
    "Retained live evidence only; not complete bank settlement, fees, costs, tax or audited profit.",
  );
  metadata(
    "refund_coverage",
    "Actual full refunds of verified manual or online collections may be entered from independently reviewed completed account records. Approval is not money returned. Partial refunds and automatic provider refund feeds are unavailable.",
  );
  metadata(
    "name_scope",
    "Current native account display name; not historic or provider-verified payer name.",
  );
  metadata(
    "privacy",
    "Private names/codes: protect this file. Sign-out cannot revoke downloads. Import transaction references as Text to prevent spreadsheet rounding.",
  );
  metadata(
    "row_scope",
    "All original evidence for matched agreements; actual_at_in_date_scope marks date contribution. Agreement creation is not income; unrecorded is not zero.",
  );
  const inRange = (value: string | null) =>
    value === null
      ? ""
      : String(
          Date.parse(value) >= Date.parse(report.filter.from) &&
            Date.parse(value) < Date.parse(report.filter.to),
        );
  for (const record of report.records) {
    const emit = (
      type: string,
      state: string,
      at: string | null,
      recorded: string | null,
      reference: string | null,
      amount: string | null,
    ) =>
      row(
        [
          type,
          record.reference,
          record.accountName,
          record.method,
          record.status,
          state,
          at ?? "",
          recorded ?? "",
          reference ?? "",
          "KES",
          amount ?? "",
          amount === null ? "" : decimal(amount),
          inRange(at),
          "",
          "",
          "",
          "",
        ],
        [10, 11],
      );
    emit(
      "agreement_not_income",
      "retained_agreement",
      record.createdAt,
      record.createdAt,
      null,
      record.agreementMinor,
    );
    emit(
      "collection",
      record.collectionSource ?? "unverified_or_not_recorded",
      record.paidAt,
      record.collectionRecordedAt,
      record.collectionReference,
      record.collectionMinor,
    );
    emit(
      "refund",
      record.refundSource ?? record.refundState,
      record.refundedAt,
      record.refundRecordedAt,
      record.refundReference,
      record.refundMinor,
    );
    emit(
      "net_retained_all_times_not_date_total",
      "retained_evidence_only",
      null,
      null,
      null,
      record.collectionMinor === null
        ? null
        : String(BigInt(record.collectionMinor) - BigInt(record.refundMinor ?? "0")),
    );
  }
  for (const cost of report.costs)
    row(
      [
        "cost_latest_version",
        cost.paymentReference ?? cost.id,
        "",
        "",
        "",
        "operator_reviewed",
        cost.occurredAt,
        cost.recordedAt,
        "",
        "KES",
        cost.amountMinor,
        decimal(cost.amountMinor),
        "true",
        cost.category,
        String(cost.version),
        "",
        "",
      ],
      [10, 11, 14],
    );
  metadata("matched_agreements", String(report.summary.matchedRecords));
  metadata("unverified_collections", String(report.summary.unverifiedRecords));
  for (const [key, amount] of Object.entries(report.summary)) {
    if (!key.endsWith("Minor")) continue;
    const value = typeof amount === "string" ? amount : null;
    row(
      [
        "summary_date_scope",
        "",
        "",
        "",
        "",
        "retained_evidence_only",
        "",
        "",
        "",
        "KES",
        value ?? "",
        value === null ? "" : decimal(value),
        "",
        "",
        "",
        key,
        value === null ? "Unavailable with method/status filters" : "",
      ],
      [10, 11],
    );
  }
  metadata("actual_profit", "Unavailable; recorded cash surplus is not audited profit.");
  return `﻿${rows.join("\r\n")}\r\n`;
}
