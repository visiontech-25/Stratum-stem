"use client";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import {
  billingCommand,
  billingReadCommand,
  billingReply,
  billingSheetRead,
  billingSheetReply,
  billingSheetFilter,
  billingCostCommand,
  validateBillingSheetRead,
  billingCostReceiptMatches,
  type BillingCostCommand,
  type BillingSheetRead,
  type BillingSheetReply,
  type BillingCommand,
  type BillingReadCommand,
  type BillingReply,
} from "@/lib/billing-contract";
import {
  billingEvidenceCanChange,
  billingHasRefundableCollection,
  billingReceiptMatches,
} from "@/lib/billing-evidence-guards";
import { staffFactorProjection } from "@/lib/staff-factor-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";
import { billingSheetCsv } from "@/lib/billing-sheet-csv";

type Evidence = NonNullable<Extract<BillingReply, { state: "record" }>["evidence"]>;
const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorsReply = staffFactorProjection.extend({ state: z.literal("factors") });
/** Explicit private reconciliation and separately reviewed sheet/cost control. No mount reads, autosave or financial retry.
 * @param enabled Dedicated reviewed configuration availability, never authority.
 * @param sheetEnabled Separate default-off sheet/cost review; old billing configuration is insufficient.
 * @param completedRefundEnabled Separate reviewed migration/evidence availability for completed full refunds.
 * @param receiptsOnly Read-only receipt presentation using the same native billing authority; not a new permission or notice feed.
 * @remarks Five-minute/hide/pagehide/restore clearing, synchronous one-request reservation and unknown-write lock.
 * Actual Till fields start empty; provider activation uses exact retained facts/digest. Native comparison and conflicts remain independent.
 */
export function BillingPortalControl({
  enabled,
  sheetEnabled = false,
  completedRefundEnabled = false,
  receiptsOnly = false,
}: {
  enabled: boolean;
  sheetEnabled?: boolean;
  completedRefundEnabled?: boolean;
  receiptsOnly?: boolean;
}) {
  const configurationKey = `${enabled}:${sheetEnabled}:${receiptsOnly}:${completedRefundEnabled}`;
  const [configuration, setConfiguration] = useState(configurationKey);
  const [listed, setListed] = useState<Extract<BillingReply, { state: "listed" }> | null>(null);
  const [evidence, setEvidence] = useState<Evidence | null>(null),
    [staged, setStaged] = useState<BillingCommand | BillingCostCommand | null>(null);
  const [sheet, setSheet] = useState<Extract<BillingSheetReply, { state: "sheet" }> | null>(null);
  const [costs, setCosts] = useState<Extract<BillingSheetReply, { state: "costs" }> | null>(null);
  const [costRecord, setCostRecord] = useState<Extract<
    BillingSheetReply,
    { state: "cost_record" }
  > | null>(null);
  const costDraft = useRef<HTMLFormElement>(null),
    costRecordSelector = useRef<string | null>(null);
  const [costRecordKey, setCostRecordKey] = useState<string | null>(null);
  const [factors, setFactors] = useState<string[]>([]),
    [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [message, setMessage] = useState("Private billing presentation cleared.");
  const region = useRef<HTMLDivElement>(null),
    draft = useRef<HTMLFormElement>(null),
    refundDraft = useRef<HTMLFormElement>(null),
    verification = useRef<HTMLFormElement>(null);
  const pending = useRef<AbortController | null>(null),
    generation = useRef(0),
    uncertain = useRef(false),
    attempted = useRef(false);
  const expiresAt = useRef(0),
    expiry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const downloadUrl = useRef<string | null>(null),
    downloadExpiry = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Reset render-visible records before committing changed configuration; retain uncertain-write locks.
  if (configuration !== configurationKey) {
    setConfiguration(configurationKey);
    setListed(null);
    setEvidence(null);
    setStaged(null);
    setFactors([]);
    setSheet(null);
    setCosts(null);
    setCostRecord(null);
    setCostRecordKey(null);
    setBusy(false);
    if (!locked) setMessage("Private billing presentation cleared.");
  }
  const releaseDownload = useCallback(() => {
    if (downloadUrl.current) URL.revokeObjectURL(downloadUrl.current);
    downloadUrl.current = null;
    if (downloadExpiry.current) clearTimeout(downloadExpiry.current);
    downloadExpiry.current = null;
  }, []);
  const clearInputs = useCallback(() => {
    for (const form of [
      draft.current,
      refundDraft.current,
      verification.current,
      costDraft.current,
    ]) {
      for (const element of Array.from(form?.elements ?? [])) {
        if (element instanceof HTMLInputElement) {
          if (element.type === "checkbox" || element.type === "radio") {
            element.checked = false;
            element.defaultChecked = false;
          } else {
            element.value = "";
            element.defaultValue = "";
          }
        } else if (element instanceof HTMLTextAreaElement) {
          element.value = "";
          element.defaultValue = "";
        } else if (element instanceof HTMLSelectElement) {
          for (const option of element.options) option.defaultSelected = false;
          element.value = "";
        }
      }
    }
  }, []);
  const presentation = useCallback(() => {
    if (region.current) region.current.hidden = true;
    clearInputs();
    releaseDownload();
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = null;
    expiresAt.current = 0;
    setListed(null);
    setEvidence(null);
    setStaged(null);
    setFactors([]);
    setSheet(null);
    setCosts(null);
    setCostRecord(null);
    costRecordSelector.current = null;
    setCostRecordKey(null);
  }, [clearInputs, releaseDownload]);
  const clear = useCallback(() => {
    if (pending.current && attempted.current) {
      uncertain.current = true;
      setLocked(true);
    }
    generation.current++;
    pending.current?.abort();
    pending.current = null;
    attempted.current = false;
    presentation();
    setBusy(false);
    setMessage(
      uncertain.current
        ? "Interrupted financial change: outcome unknown. Do not repeat or replace it."
        : "Private billing presentation cleared.",
    );
  }, [presentation]);
  useEffect(() => {
    // State starts empty and is reset during configuration changes; clear DOM capabilities here.
    const element = region.current;
    if (element) element.hidden = true;
    clearInputs();
    releaseDownload();
    costRecordSelector.current = null;
    const hidden = () => {
      if (document.visibilityState !== "visible") clear();
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) clear();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", restored);
    return () => {
      if (pending.current && attempted.current) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Interrupted financial change: outcome unknown. Do not repeat or replace it.");
      }
      invalidateGeneration(generation);
      pending.current?.abort();
      pending.current = null;
      attempted.current = false;
      if (element) element.hidden = true;
      clearInputs();
      releaseDownload();
      if (expiry.current) clearTimeout(expiry.current);
      expiry.current = null;
      expiresAt.current = 0;
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", restored);
    };
  }, [clear, clearInputs, releaseDownload, configurationKey]);
  async function perform(
    action: "read" | "factors" | "change",
    read: BillingReadCommand | BillingSheetRead,
    command?: BillingCommand | BillingCostCommand,
    totp?: string,
    factor?: string,
  ) {
    if (
      !enabled ||
      pending.current ||
      document.visibilityState !== "visible" ||
      ((!sheetEnabled || receiptsOnly) &&
        (read.kind === "sheet" ||
          read.kind === "sheet_export" ||
          read.kind === "costs" ||
          read.kind === "cost_record")) ||
      (read.kind === "sheet_export" &&
        (action !== "read" ||
          expiresAt.current <= Date.now() ||
          !sheet ||
          JSON.stringify(read.filter) !== JSON.stringify(sheet.filter))) ||
      (action !== "read" &&
        (receiptsOnly || uncertain.current || expiresAt.current <= Date.now())) ||
      (action === "read" &&
        read.kind === "list" &&
        read.after &&
        (expiresAt.current <= Date.now() || read.after !== listed?.next)) ||
      (action === "read" &&
        (read.kind === "sheet" || read.kind === "costs") &&
        read.after !== null &&
        (expiresAt.current <= Date.now() ||
          read.after !== (read.kind === "sheet" ? sheet?.next : costs?.next)))
    )
      return;
    const reporting =
      read.kind === "sheet" ||
      read.kind === "sheet_export" ||
      read.kind === "costs" ||
      read.kind === "cost_record";
    const parsedRead = reporting ? billingSheetRead.parse(read) : billingReadCommand.parse(read);
    const parsed = command
      ? command.kind === "cost_save"
        ? billingCostCommand.parse(command)
        : billingCommand.parse(command)
      : null;
    const before = evidence,
      beforeCost = costRecord,
      lifetime = expiresAt.current;
    const controller = new AbortController(),
      own = ++generation.current;
    pending.current = controller;
    attempted.current = false;
    setBusy(true);
    if (action === "factors") {
      clearInputs();
      setFactors([]);
    } else presentation();
    const current = () =>
      own === generation.current &&
      pending.current === controller &&
      !controller.signal.aborted &&
      document.visibilityState === "visible";
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const ready = await staffBoundedJson("/api/billing", { method: "GET" }, controller.signal);
      if (!current() || ready.status !== 200) throw new Error();
      const form = new URLSearchParams({ csrf: preparation.parse(ready.body).csrf, action });
      if (action === "change" && parsed) {
        form.set("command", JSON.stringify(parsed));
        form.set("code", totp ?? "");
        form.set("factor_id", factor ?? "");
      } else form.set("read", JSON.stringify(parsedRead));
      if (
        !current() ||
        (action !== "read" && lifetime <= Date.now()) ||
        (parsedRead.kind === "sheet_export" && lifetime <= Date.now()) ||
        (action === "read" &&
          (parsedRead.kind === "list" ||
            parsedRead.kind === "sheet" ||
            parsedRead.kind === "costs") &&
          parsedRead.after &&
          lifetime <= Date.now())
      )
        throw new Error();
      attempted.current = action === "change";
      const response = await staffBoundedJson(
        "/api/billing",
        {
          method: "POST",
          body: form,
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        },
        controller.signal,
        parsedRead.kind === "sheet_export" ? 2_097_152 : 1_048_576,
      );
      if (!current()) throw new Error();
      if (action === "factors" && response.status === 200) {
        if (lifetime <= Date.now()) throw new Error();
        setFactors(factorsReply.parse(response.body).factors.map((row) => row.id));
        setMessage("Own factors loaded. Stored comparison remains expiring; enter fresh own TOTP.");
        return;
      }
      if (reporting) {
        const reply =
          action === "change"
            ? billingSheetReply.parse(response.body)
            : validateBillingSheetRead(response.body, billingSheetRead.parse(parsedRead));
        if (reply.state === "unknown") {
          if (response.status !== 503 || action !== "change") throw new Error();
          uncertain.current = true;
          setLocked(true);
          presentation();
          setMessage("Recorded-cost write unknown. Do not repeat or replace it.");
          return;
        }
        if (reply.state === "denied") {
          if (![400, 401, 403, 409, 413, 415, 429, 503].includes(response.status))
            throw new Error();
          presentation();
          setMessage("Report/cost request denied. No financial absence inferred.");
          return;
        }
        if (response.status !== 200) throw new Error();
        if (action === "change") {
          if (
            !parsed ||
            parsed.kind !== "cost_save" ||
            !beforeCost?.canWrite ||
            (beforeCost.record?.version ?? 0) !== parsed.version ||
            !billingCostReceiptMatches(reply, parsed)
          )
            throw new Error();
          setMessage(
            "Exact cost version committed. Read the sheet explicitly again; totals were not refreshed automatically.",
          );
          return;
        }
        if (reply.state === "sheet_export" && parsedRead.kind === "sheet_export") {
          if (lifetime <= Date.now()) throw new Error();
          const csv = billingSheetCsv(reply, parsedRead);
          if (!current() || lifetime <= Date.now()) throw new Error();
          releaseDownload();
          downloadUrl.current = URL.createObjectURL(
            new Blob([csv], { type: "text/csv;charset=utf-8" }),
          );
          const anchor = document.createElement("a");
          anchor.href = downloadUrl.current;
          anchor.download = `billing-${new Date(reply.asOf).toISOString().slice(0, 10)}.csv`;
          anchor.hidden = true;
          anchor.referrerPolicy = "no-referrer";
          try {
            document.body.append(anchor);
            anchor.click();
          } finally {
            anchor.remove();
          }
          downloadExpiry.current = setTimeout(releaseDownload, 10000);
          setMessage(
            "Complete-filter CSV download requested from a fresh single native snapshot, including date-only latest costs. Keep the private file secure; sign-out cannot revoke it. No money was sent.",
          );
          return;
        }
        if (reply.state === "sheet") setSheet(reply);
        else if (reply.state === "costs") setCosts(reply);
        else if (reply.state === "cost_record" && parsedRead.kind === "cost_record") {
          setCostRecord(reply);
          costRecordSelector.current = parsedRead.id;
          setCostRecordKey(parsedRead.id);
        } else throw new Error();
        expiresAt.current = Date.now() + 300000;
        expiry.current = setTimeout(clear, 300000);
        if (region.current) region.current.hidden = false;
        setMessage(
          "Private retained-evidence report loaded. Totals cover the full filter, not only this page; actual profit remains unverified.",
        );
        return;
      }
      const reply = billingReply.parse(response.body);
      if (reply.state === "unknown") {
        if (response.status !== 503 || action !== "change") throw new Error();
        uncertain.current = true;
        setLocked(true);
        setMessage("Reconciliation outcome unknown. Do not repeat it.");
        return;
      }
      if (reply.state === "denied") {
        if (![400, 401, 403, 409, 413, 415, 429, 503].includes(response.status)) throw new Error();
        presentation();
        setMessage("Billing request denied. No payment or absence inferred.");
        return;
      }
      if (response.status !== 200) throw new Error();
      if (action === "change") {
        if (
          !parsed ||
          parsed.kind === "cost_save" ||
          !before ||
          !billingReceiptMatches(before, reply, parsed) ||
          reply.state !== "committed"
        )
          throw new Error();
        setEvidence(reply.evidence);
      } else if (parsedRead.kind === "record") {
        if (
          reply.state !== "record" ||
          (reply.evidence && reply.evidence.record.reference !== parsedRead.reference)
        )
          throw new Error();
        setEvidence(reply.evidence);
      } else if (parsedRead.kind === "list") {
        if (
          reply.state !== "listed" ||
          new Set(reply.records.map((row) => row.reference)).size !== reply.records.length ||
          reply.records.some((row) => row.reference === parsedRead.after) ||
          (reply.next &&
            (reply.records.length !== 30 || reply.next !== reply.records.at(-1)?.reference))
        )
          throw new Error();
        setListed(reply);
      } else throw new Error("Wrong read purpose.");
      expiresAt.current = Date.now() + 300000;
      expiry.current = setTimeout(clear, 300000);
      if (region.current) region.current.hidden = false;
      setMessage(
        reply.state === "committed"
          ? "Native financial operation acknowledged with immutable evidence. A resolution preserves original status and queues no new mail. Refund authorization does not send money; recorded completion is separately reviewed actual account evidence. Reconciliation receipts follow the retained choice; queued is not delivered or service provision."
          : "Bounded private evidence read; verify actual Till records independently.",
      );
    } catch {
      if (own === generation.current) {
        presentation();
        if (attempted.current) {
          uncertain.current = true;
          setLocked(true);
        }
        setMessage(
          attempted.current
            ? "Financial outcome unknown. Cancellation is not rollback; do not repeat."
            : "Billing evidence unavailable; no payment or absence inferred.",
        );
      }
    } finally {
      clearTimeout(timer);
      if (pending.current === controller) {
        pending.current = null;
        attempted.current = false;
        setBusy(false);
      }
    }
  }
  function stage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (receiptsOnly || !evidence || locked || pending.current || expiresAt.current <= Date.now())
      return;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    if (values.actualReview !== "on") {
      setMessage("Independently compare the actual account record and review conflicts first.");
      return;
    }
    try {
      if (
        evidence.record.method === "paystack"
          ? values.kind !== "activate_paystack" && values.kind !== "activate_paystack_late"
          : ![
              "confirm",
              "confirm_late",
              "reject",
              "review_transfer",
              "authorize_refund",
              "record_refund",
            ].includes(String(values.kind))
      )
        throw new Error();
      const common = {
        reference: evidence.record.reference,
        version: evidence.record.version,
        reviewReference: values.reviewReference,
        conflictReviewReference: values.conflictReviewReference,
      };
      const period = {
        periodStartsAt: values.periodStartsAt,
        periodEndsAt: values.periodEndsAt,
        periodReviewReference: values.periodReviewReference,
      };
      const late = values.kind === "confirm_late" || values.kind === "activate_paystack_late";
      const resolutionVersion = evidence.record.resolution?.version ?? 0;
      const command = billingCommand.parse(
        values.kind === "review_transfer"
          ? {
              ...common,
              kind: "review_transfer",
              resolutionVersion,
              code: values.transactionCode,
              amountMinor: Number(values.amountMinor),
              currency: "KES",
              tillNumber: values.tillNumber,
              paidAt: values.paidAt,
              payerReviewReference: values.payerReviewReference,
            }
          : values.kind === "authorize_refund"
            ? {
                ...common,
                kind: "authorize_refund",
                resolutionVersion,
                policyReviewReference: values.policyReviewReference,
              }
            : values.kind === "record_refund"
              ? {
                  ...common,
                  kind: "record_refund",
                  resolutionVersion,
                  refundCode: values.refundCode,
                  refundedAt: values.refundedAt,
                  amountMinor: Number(values.refundAmountMinor),
                  currency: "KES",
                  recipientReviewReference: values.recipientReviewReference,
                }
              : evidence.record.method === "paystack" && evidence.provider
                ? {
                    ...common,
                    ...period,
                    kind: values.kind,
                    evidenceDigest: evidence.provider.evidenceDigest,
                    amountMinor: evidence.provider.amountMinor,
                    currency: evidence.provider.currency,
                    paidAt: evidence.provider.paidAt,
                    ...(late ? { lateReviewReference: values.lateReviewReference } : {}),
                  }
                : values.kind === "confirm" || values.kind === "confirm_late"
                  ? {
                      ...common,
                      ...period,
                      kind: values.kind,
                      code: values.transactionCode,
                      amountMinor: Number(values.amountMinor),
                      currency: "KES",
                      tillNumber: values.tillNumber,
                      paidAt: values.paidAt,
                      ...(late ? { lateReviewReference: values.lateReviewReference } : {}),
                    }
                  : { ...common, kind: "reject", reason: values.reason },
      );
      if (!billingEvidenceCanChange(evidence, command)) throw new Error();
      if (
        !window.confirm(
          "Stage this exact reviewed operation? Original closure, reconciliation and permanent codes stay retained. A transfer review excludes later activation; refund authorization sends no money. Completion requires actual full refund-to-original-payer evidence and a different native reviewer. No automatic charge or retry.",
        )
      )
        return;
      setStaged(command);
      setFactors([]);
      clearInputs();
    } catch {
      setMessage("Complete canonical actual-record facts and distinct genuine review references.");
    }
  }
  function stageCompletedRefund(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !completedRefundEnabled ||
      receiptsOnly ||
      !evidence ||
      locked ||
      pending.current ||
      document.visibilityState !== "visible" ||
      expiresAt.current <= Date.now()
    )
      return;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    try {
      if (values.actualReview !== "on") throw new Error();
      const command = billingCommand.parse({
        kind: "record_completed_refund",
        reference: evidence.record.reference,
        version: evidence.record.version,
        amountMinor: Number(values.amountMinor),
        currency: "KES",
        refundedAt: values.refundedAt,
        refundReference: values.refundReference,
        reviewReference: values.reviewReference,
        recipientReviewReference: values.recipientReviewReference,
        conflictReviewReference: values.conflictReviewReference,
      });
      if (!billingEvidenceCanChange(evidence, command)) throw new Error();
      setStaged(command);
      setFactors([]);
      clearInputs();
      setMessage(
        "Actual full refund staged. Load your own factor and verify this exact record; no money is sent.",
      );
    } catch {
      setMessage(
        "Compare the actual completed outgoing transfer with the original paid amount and recipient, and supply distinct review references.",
      );
    }
  }
  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      receiptsOnly ||
      !staged ||
      locked ||
      pending.current ||
      expiresAt.current <= Date.now() ||
      (staged.kind === "cost_save" ? !costRecord?.canWrite : !evidence)
    )
      return;
    const values = new FormData(event.currentTarget),
      code = String(values.get("code") ?? ""),
      factor = String(values.get("factor") ?? "");
    clearInputs();
    if (!/^\d{6}$/.test(code) || !factors.includes(factor)) {
      setMessage("Choose a loaded own verified factor and fresh six-digit TOTP.");
      return;
    }
    void perform(
      "change",
      staged.kind === "cost_save"
        ? { kind: "cost_record", id: staged.id }
        : { kind: "record", reference: staged.reference },
      staged,
      code,
      factor,
    );
  }
  function loadSheet(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const values = new FormData(event.currentTarget);
      const filter = billingSheetFilter.parse({
        from: String(values.get("from") ?? ""),
        to: String(values.get("to") ?? ""),
        timezone: String(values.get("timezone") ?? ""),
        method: values.get("method") || null,
        status: values.get("status") || null,
      });
      void perform("read", { kind: "sheet", after: null, filter });
    } catch {
      setMessage(
        "Enter exact ISO start/end instants with offsets, an IANA timezone and a range of at most 366 days.",
      );
    }
  }
  function stageCost(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !costRecord?.canWrite ||
      receiptsOnly ||
      busy ||
      locked ||
      pending.current ||
      expiresAt.current <= Date.now()
    )
      return;
    try {
      const values = new FormData(event.currentTarget);
      if (
        values.get("actualReview") !== "on" ||
        !/^(0|[1-9][0-9]{0,8})$/.test(String(values.get("amountMinor") ?? ""))
      )
        throw new Error();
      const command = billingCostCommand.parse({
        kind: "cost_save",
        id: costRecord.record?.id ?? costRecordSelector.current,
        version: costRecord.record?.version ?? 0,
        fields: {
          category: values.get("category"),
          amountMinor: Number(values.get("amountMinor")),
          paymentReference: values.get("paymentReference") || null,
          occurredAt: values.get("occurredAt"),
          note: values.get("note"),
          reviewReference: values.get("reviewReference"),
        },
      });
      if (costRecord.record?.fields.reviewReference === command.fields.reviewReference)
        throw new Error();
      if (
        !window.confirm(
          "Append this exact actual cost/correction? Existing versions remain retained. A zero amount corrects a prior record, not company-wide costs. No money is sent.",
        )
      )
        return;
      setStaged(command);
      setFactors([]);
      clearInputs();
    } catch {
      setMessage(
        "Complete actual cost facts, positive initial amount, fee payment reference and genuine review. Zero is for a reviewed correction only.",
      );
    }
  }
  function money(value: string): string {
    const amount = BigInt(value),
      absolute = amount < 0n ? -amount : amount;
    return `${amount < 0n ? "−" : ""}KES ${(absolute / 100n).toLocaleString("en-KE")}.${String(absolute % 100n).padStart(2, "0")}`;
  }
  function readCost(id: string) {
    void perform("read", { kind: "cost_record", id });
  }
  if (!enabled)
    return (
      <section className="settings-card">
        <h2>{receiptsOnly ? "Receipt history" : "Payment records"}</h2>
        <p>Connect the billing database before loading receipts or recording a payment.</p>
        <a className="text-link" href="/setup">
          Check billing setup
        </a>
      </section>
    );
  return (
    <section
      aria-label={
        receiptsOnly ? "Private subscription receipt inspection" : "Private payments and billing"
      }
    >
      <div className="button-row">
        <button
          type="button"
          disabled={!enabled || busy}
          onClick={() => void perform("read", { kind: "list", after: null })}
        >
          {receiptsOnly
            ? "Read bounded payment list for receipt inspection"
            : "Read bounded billing list explicitly"}
        </button>
        <button type="button" onClick={clear}>
          Clear private evidence
        </button>
      </div>
      <p role="status">{message}</p>
      {!receiptsOnly && !sheetEnabled && (
        <p>
          The separate sheet/cost review is unavailable. Existing reconciliation reviews do not
          enable the new report.
        </p>
      )}
      {!receiptsOnly && (
        <form onSubmit={loadSheet}>
          <fieldset disabled={!enabled || !sheetEnabled || busy}>
            <legend>Read full-scope payment sheet</legend>
            <label>
              Start instant, inclusive
              <input name="from" required placeholder="YYYY-MM-DDT00:00:00+03:00" maxLength={64} />
            </label>
            <label>
              End instant, exclusive
              <input name="to" required placeholder="YYYY-MM-DDT00:00:00+03:00" maxLength={64} />
            </label>
            <label>
              Display IANA timezone
              <input name="timezone" required placeholder="Africa/Nairobi" maxLength={80} />
            </label>
            <label>
              Recorded method
              <select name="method">
                <option value="">All methods</option>
                <option value="mpesa_till">M-Pesa Till</option>
                <option value="paystack">Paystack, method unverified</option>
                <option value="paystack_card">Paystack card evidence</option>
                <option value="paystack_mobile_money">Paystack mobile-money evidence</option>
              </select>
            </label>
            <label>
              Agreement status
              <select name="status">
                <option value="">All statuses</option>
                {["pending", "submitted", "confirmed", "rejected", "cancelled", "expired"].map(
                  (status) => (
                    <option key={status} value={status}>
                      {status}
                    </option>
                  ),
                )}
              </select>
            </label>
            <button type="submit">Read payment sheet and full-filter totals</button>
          </fieldset>
        </form>
      )}
      <div ref={region} hidden={!listed && !evidence && !sheet && !costs && !costRecord}>
        {sheet && (
          <section aria-label="Private payment sheet">
            <h2>Payment sheet · retained evidence</h2>
            <p>
              {sheet.filter.from} inclusive to {sheet.filter.to} exclusive · display zone{" "}
              {sheet.filter.timezone} · method {sheet.filter.method ?? "all"} · status{" "}
              {sheet.filter.status ?? "all"} · read at {sheet.asOf}. {sheet.summary.matchedRecords}{" "}
              matching records; {sheet.summary.unverifiedRecords} without recorded verified/reviewed
              collection evidence. Pages are separate current reads, not a frozen export.
            </p>
            <p>
              Collections use payment time; refunds use refund time, including refunds of older
              collections. Agreement totals use creation time. Costs use the date range only,
              regardless of method/status filters. Row net uses all retained collection/refund
              evidence for that agreement, not the date-window total. No bank settlement, complete
              fees/costs, partial refunds or actual profit is established. Full completed refunds
              can be recorded for verified manual or online payments; approval alone is excluded.
              Zero means no matching recorded evidence, not proof no money moved.
            </p>
            <dl>
              <dt>Agreements created in range · not income</dt>
              <dd>{money(sheet.summary.agreementMinor)}</dd>
              <dt>Recorded live collections · provider-verified or operator-reviewed</dt>
              <dd>{money(sheet.summary.collectionMinor)}</dd>
              <dt>Recorded completed refunds in range</dt>
              <dd>{money(sheet.summary.refundMinor)}</dd>
              <dt>Net recorded collections</dt>
              <dd>{money(sheet.summary.netMinor)}</dd>
              <dt>Recorded processor fees · date scope</dt>
              <dd>{money(sheet.summary.feeMinor)}</dd>
              <dt>Recorded operating costs · date scope</dt>
              <dd>{money(sheet.summary.operatingMinor)}</dd>
              <dt>Recorded cash surplus/deficit · not audited profit</dt>
              <dd>
                {sheet.summary.recordedSurplusMinor === null
                  ? "Unavailable with method/status filters"
                  : money(sheet.summary.recordedSurplusMinor)}
              </dd>
              <dt>Actual profit</dt>
              <dd>
                Unavailable: complete costs, fees, settlement and accounting evidence have not been
                established.
              </dd>
            </dl>
            <p>
              Account names below are current account display names, not verified payer identities.
              Transaction references and recorded/verified times remain private. CSV reads the
              complete filter again as one fresh snapshot; it may differ from this earlier page.
              Downloads cannot be revoked by clearing this page or signing out.
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (
                  window.confirm(
                    "Download this complete-filter private billing CSV, including names, transaction references and date-only latest costs? Protect the file; sign-out cannot revoke it. This is a fresh snapshot, not a copy of the visible page.",
                  )
                )
                  void perform("read", { kind: "sheet_export", filter: sheet.filter });
              }}
            >
              Download complete-filter CSV for Excel
            </button>
            <div
              className="table-scroll"
              role="region"
              aria-label="Payment table, scroll horizontally"
              tabIndex={0}
            >
              <table>
                <caption>
                  Matching agreements and retained transfer/refund evidence · amounts in KES
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Reference</th>
                    <th scope="col">Current account name · not verified payer</th>
                    <th scope="col">Created</th>
                    <th scope="col">Recorded method</th>
                    <th scope="col">Status</th>
                    <th scope="col">Agreement</th>
                    <th scope="col">Collection</th>
                    <th scope="col">Refund</th>
                    <th scope="col">Net retained collection · all times</th>
                  </tr>
                </thead>
                <tbody>
                  {sheet.records.map((row) => (
                    <tr key={row.id}>
                      <th scope="row">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void perform("read", { kind: "record", reference: row.reference })
                          }
                        >
                          {row.reference}
                        </button>
                      </th>
                      <td>{row.accountName}</td>
                      <td>
                        {new Date(row.createdAt).toLocaleString("en-KE", {
                          timeZone: sheet.filter.timezone,
                        })}
                      </td>
                      <td>{row.method.replaceAll("_", " ")}</td>
                      <td>{row.status}</td>
                      <td>{money(row.agreementMinor)}</td>
                      <td>
                        {row.collectionMinor === null ? (
                          "Unverified / not recorded"
                        ) : (
                          <>
                            {money(row.collectionMinor)} ·{" "}
                            {row.collectionSource?.replaceAll("_", " ")}
                            <br />
                            Paid:{" "}
                            {row.paidAt &&
                              new Date(row.paidAt).toLocaleString("en-KE", {
                                timeZone: sheet.filter.timezone,
                              })}
                            <br />
                            Reference: {row.collectionReference}
                            <br />
                            Recorded/verified:{" "}
                            {row.collectionRecordedAt &&
                              new Date(row.collectionRecordedAt).toLocaleString("en-KE", {
                                timeZone: sheet.filter.timezone,
                              })}
                          </>
                        )}
                      </td>
                      <td>
                        {row.refundState.replaceAll("_", " ")}
                        {row.refundMinor !== null && (
                          <>
                            <br />
                            {money(row.refundMinor)} · {row.refundSource?.replaceAll("_", " ")}
                            <br />
                            Refunded:{" "}
                            {row.refundedAt &&
                              new Date(row.refundedAt).toLocaleString("en-KE", {
                                timeZone: sheet.filter.timezone,
                              })}
                            <br />
                            Reference: {row.refundReference}
                            <br />
                            Recorded:{" "}
                            {row.refundRecordedAt &&
                              new Date(row.refundRecordedAt).toLocaleString("en-KE", {
                                timeZone: sheet.filter.timezone,
                              })}
                          </>
                        )}
                      </td>
                      <td>
                        {row.collectionMinor === null
                          ? "Unavailable · collection unverified"
                          : money(
                              String(BigInt(row.collectionMinor) - BigInt(row.refundMinor ?? "0")),
                            )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {sheet.records.length === 0 && (
              <p>No matching retained records. This is not proof no external payment exists.</p>
            )}
            {sheet.next && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void perform("read", { kind: "sheet", filter: sheet.filter, after: sheet.next })
                }
              >
                Read next current sheet page
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => void perform("read", { kind: "costs", after: null })}
            >
              Read recorded cost versions
            </button>
            {sheet.canWriteCosts && (
              <button
                type="button"
                disabled={busy || locked}
                onClick={() => readCost(crypto.randomUUID())}
              >
                Prepare a new actual cost · no write yet
              </button>
            )}
          </section>
        )}
        {costs && (
          <section aria-label="Recorded costs">
            <h2>Latest recorded cost versions</h2>
            <p>
              All retained costs, not the payment filter. Corrections append history. Zero is a
              reviewed correction, not absence of company costs.
            </p>
            <ul>
              {costs.records.map((row) => (
                <li key={row.id}>
                  {row.fields.category} · {money(String(row.fields.amountMinor))} ·{" "}
                  {row.fields.occurredAt} · version {row.version}
                  <p>{row.fields.note}</p>
                  {costs.canWrite && (
                    <button
                      type="button"
                      disabled={busy || locked}
                      onClick={() => readCost(row.id)}
                    >
                      Read exact cost for correction
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {costs.next && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void perform("read", { kind: "costs", after: costs.next })}
              >
                Read next current cost page
              </button>
            )}
            {costs.canWrite && (
              <button
                type="button"
                disabled={busy || locked}
                onClick={() => readCost(crypto.randomUUID())}
              >
                Prepare new actual cost
              </button>
            )}
          </section>
        )}
        {costRecord && (
          <section aria-label="Exact recorded cost">
            <h2>
              {costRecord.record
                ? `Cost correction · version ${costRecord.record.version}`
                : "New actual cost"}
            </h2>
            {costRecord.canWrite && (
              <form
                ref={costDraft}
                key={`${costRecord.record?.id ?? costRecordKey}:${costRecord.record?.version ?? 0}`}
                onSubmit={stageCost}
              >
                <fieldset disabled={busy || locked || !!staged}>
                  <legend>Actual cost evidence · KES</legend>
                  <label>
                    Category
                    <select
                      name="category"
                      defaultValue={costRecord.record?.fields.category ?? "other"}
                    >
                      {["processor_fee", "hardware", "transport", "venue", "other"].map((value) => (
                        <option key={value} value={value}>
                          {value.replaceAll("_", " ")}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Amount, integer KES minor units
                    <input
                      name="amountMinor"
                      required
                      inputMode="numeric"
                      maxLength={9}
                      defaultValue={costRecord.record?.fields.amountMinor ?? ""}
                    />
                  </label>
                  <label>
                    Original payment reference · only for processor fee
                    <input
                      name="paymentReference"
                      maxLength={52}
                      defaultValue={costRecord.record?.fields.paymentReference ?? ""}
                    />
                  </label>
                  <label>
                    Actual cost instant, ISO with offset
                    <input
                      name="occurredAt"
                      required
                      maxLength={64}
                      defaultValue={costRecord.record?.fields.occurredAt ?? ""}
                    />
                  </label>
                  <label>
                    Private explanation/correction note
                    <textarea
                      name="note"
                      required
                      maxLength={500}
                      defaultValue={costRecord.record?.fields.note ?? ""}
                    />
                  </label>
                  <label>
                    New genuine private review reference
                    <input name="reviewReference" required maxLength={200} autoComplete="off" />
                  </label>
                  <label>
                    <input type="checkbox" name="actualReview" required /> I reviewed the actual
                    cost and whether this duplicates an existing entry.
                  </label>
                  <button type="submit">Stage exact cost/correction · not send money</button>
                </fieldset>
              </form>
            )}
            {staged?.kind === "cost_save" && (
              <>
                <p>
                  Staged exact cost version {staged.version + 1}. History remains retained; no
                  payment/refund is performed.
                </p>
                <button
                  type="button"
                  disabled={busy || locked}
                  onClick={() => void perform("factors", { kind: "cost_record", id: staged.id })}
                >
                  Load own verified factors
                </button>
                <form ref={verification} onSubmit={verify}>
                  <fieldset disabled={busy || locked || !factors.length}>
                    <legend>Own exact-command TOTP</legend>
                    <label>
                      Own factor
                      <select name="factor" required>
                        {factors.map((id) => (
                          <option key={id} value={id}>
                            {id}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Fresh six-digit TOTP
                      <input
                        name="code"
                        required
                        pattern="[0-9]{6}"
                        maxLength={6}
                        autoComplete="off"
                      />
                    </label>
                    <button type="submit">Append exact cost version</button>
                  </fieldset>
                </form>
              </>
            )}
          </section>
        )}
        {listed?.records.map((row) => (
          <p key={row.reference}>
            <button
              type="button"
              disabled={busy}
              onClick={() => void perform("read", { kind: "record", reference: row.reference })}
            >
              {row.planName} · {row.reference} · {row.status}
            </button>
          </p>
        ))}
        {listed?.next && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              const after = listed?.next;
              if (after) void perform("read", { kind: "list", after });
            }}
          >
            Read next billing page
          </button>
        )}
        {evidence && (
          <article>
            <h2>{evidence.record.planName}</h2>
            <p>
              {evidence.record.reference} · {evidence.record.status} · version{" "}
              {evidence.record.version}
            </p>
            {!receiptsOnly && (
              <>
                <p>
                  Agreement: {evidence.record.amountMinor} KES minor units · Till{" "}
                  {evidence.record.tillNumber} · due {evidence.record.dueAt} ·{" "}
                  {evidence.record.timezone}
                </p>
                <p>
                  Reserved private code: {evidence.code ?? "none"}. Never copy to audit, analytics
                  or public content.
                </p>
                <p>Period policy: {evidence.record.periodPolicy}</p>
                <p>
                  Retained late-transfer policy: {evidence.record.lateTransferPolicy}.{" "}
                  {evidence.lateTransferHandling
                    ? `Explicit reviewed activation window: ${evidence.lateTransferHandling.maximumMinutes} minutes after the original due instant.`
                    : "No explicit late activation permission was retained; a later policy cannot grant it retroactively."}{" "}
                  This does not authorize a refund, replacement transfer or reopening
                  closed/rejected evidence.
                </p>
              </>
            )}
            {evidence.record.resolution && (
              <p>
                Separate resolution: {evidence.record.resolution.state} · version{" "}
                {evidence.record.resolution.version} · actual{" "}
                {evidence.record.resolution.amountMinor} KES minor units · paid{" "}
                {evidence.record.resolution.paidAt}
                {evidence.record.resolution.refundedAt
                  ? ` · refund recorded ${evidence.record.resolution.refundedAt}`
                  : ""}
                . Original status and period remain unchanged. Authorization is not sending;
                completion is retained operator review, not independent provider verification.
              </p>
            )}
            {!receiptsOnly && evidence.resolutionEvidence && (
              <p>
                Private actual transfer code: {evidence.resolutionEvidence.code} · Till{" "}
                {evidence.resolutionEvidence.tillNumber} · refund code:{" "}
                {evidence.resolutionEvidence.refundCode ?? "none"}. Never publish or copy to audit.{" "}
                {evidence.refundHandling
                  ? "Original full unactivated manual-refund rule retained."
                  : "No original refund-recording policy retained; later policies cannot grant it."}
              </p>
            )}
            <p>
              Decision: {evidence.decision ?? "not recorded"}. Notice:{" "}
              {evidence.notice ?? "not queued"}.
            </p>
            <p>
              Original policy receipt: {evidence.record.receiptDelivery}. Agreement receipt choice:{" "}
              {evidence.record.receiptPreference.delivery} (version{" "}
              {evidence.record.receiptPreference.version}). Only the customer can change it before
              reconciliation; queued recipients and attempts stay immutable.
            </p>
            {receiptsOnly && (
              <p>
                This is retained receipt evidence only, not inbox placement, reading, a retry
                instruction or service provision. Provider delivered means reported
                destination-server delivery only; failures, bounces, complaints and unknown attempts
                never permit resend. Billing authority also returns reconciliation fields; this view
                does not display them or reduce that permission.
              </p>
            )}
            {!receiptsOnly && evidence.provider && (
              <p>
                Retained provider evidence: {evidence.provider.domain} ·{" "}
                {evidence.provider.amountMinor} KES minor units · paid {evidence.provider.paidAt} ·
                verified {evidence.provider.verifiedAt}. Digest: {evidence.provider.evidenceDigest}.
                This is not a reviewed period.
              </p>
            )}
            {evidence.record.subscription && (
              <p>
                Recorded period {evidence.record.subscription.startsAt} to{" "}
                {evidence.record.subscription.endsAt}. Current-time eligibility/service provision
                needs independent checks.
              </p>
            )}
            {evidence.completedRefund && (
              <p>
                Actual full refund recorded: {money(String(evidence.completedRefund.amountMinor))} ·
                returned{" "}
                <time dateTime={evidence.completedRefund.refundedAt}>
                  {evidence.completedRefund.refundedAt}
                </time>{" "}
                {!receiptsOnly && <>· reference {evidence.completedRefund.refundReference}</>}. Paid
                history and service terms remain separate.
              </p>
            )}
            {!receiptsOnly &&
              completedRefundEnabled &&
              billingHasRefundableCollection(evidence) && (
                <form ref={refundDraft} onSubmit={stageCompletedRefund}>
                  <fieldset disabled={busy || locked}>
                    <legend>Record an actual completed full refund</legend>
                    <p>
                      Return the money through your payment provider first, then independently
                      compare its completed outgoing account record and the original customer
                      recipient.
                    </p>
                    <label>
                      Returned amount, KES integer minor units
                      <input name="amountMinor" inputMode="numeric" required />
                    </label>
                    <label>
                      Actual refund transaction reference
                      <input name="refundReference" maxLength={200} autoComplete="off" required />
                    </label>
                    <label>
                      Actual returned instant, explicit offset
                      <input name="refundedAt" placeholder="YYYY-MM-DDTHH:mm:ss+03:00" required />
                    </label>
                    <label>
                      Outgoing account-record review reference
                      <input name="reviewReference" maxLength={200} autoComplete="off" required />
                    </label>
                    <label>
                      Original-customer recipient review reference
                      <input
                        name="recipientReviewReference"
                        maxLength={200}
                        autoComplete="off"
                        required
                      />
                    </label>
                    <label>
                      Independent conflict review reference
                      <input
                        name="conflictReviewReference"
                        maxLength={200}
                        autoComplete="off"
                        required
                      />
                    </label>
                    <label>
                      <input type="checkbox" name="actualReview" required /> I checked actual
                      completed returned money, its recipient and conflicts; approval or a
                      screenshot is insufficient.
                    </label>
                    <button type="submit">Stage completed refund record</button>
                  </fieldset>
                </form>
              )}
            {!receiptsOnly &&
              ((evidence.record.method === "mpesa_till" &&
                evidence.record.allowedMethods.manual &&
                ["submitted", "rejected", "cancelled", "expired"].includes(
                  evidence.record.status,
                ) &&
                evidence.record.resolution?.state !== "refund_recorded") ||
                (!evidence.decision &&
                  evidence.record.status === "pending" &&
                  evidence.record.method === "paystack" &&
                  evidence.provider?.domain === "live")) && (
                <>
                  <form ref={draft} onSubmit={stage}>
                    <fieldset disabled={busy || locked || !!staged}>
                      <legend>Independent actual-record reconciliation</legend>
                      {evidence.record.method === "mpesa_till" ? (
                        <>
                          <label>
                            Decision
                            <select name="kind" required defaultValue="">
                              <option value="" disabled>
                                Choose reviewed operation
                              </option>
                              {!evidence.decision &&
                                !evidence.record.resolution &&
                                evidence.record.status === "submitted" && (
                                  <>
                                    <option value="confirm">Confirm exact timely transfer</option>
                                    {evidence.lateTransferHandling && (
                                      <option value="confirm_late">
                                        Confirm exact late transfer within original window
                                      </option>
                                    )}
                                    <option value="reject">Reject evidence — not refund</option>
                                  </>
                                )}
                              {!evidence.record.resolution && (
                                <option value="review_transfer">
                                  Review actual unactivated transfer — no reopening or activation
                                </option>
                              )}
                              {evidence.record.resolution?.state === "transfer_reviewed" &&
                                evidence.refundHandling && (
                                  <option value="authorize_refund">
                                    Authorize full original-policy refund — not send money
                                  </option>
                                )}
                              {evidence.record.resolution?.state === "refund_authorized" &&
                                evidence.refundHandling && (
                                  <option value="record_refund">
                                    Record independently reviewed actual full refund
                                  </option>
                                )}
                            </select>
                          </label>
                          <label>
                            Actual Till transaction code
                            <input name="transactionCode" maxLength={10} autoComplete="off" />
                          </label>
                          <label>
                            Actual amount, KES integer minor units
                            <input name="amountMinor" inputMode="numeric" />
                          </label>
                          <label>
                            Actual destination Till
                            <input name="tillNumber" inputMode="numeric" />
                          </label>
                          <label>
                            Actual paid instant, explicit offset
                            <input name="paidAt" placeholder="YYYY-MM-DDTHH:mm:ss+03:00" />
                          </label>
                          <label>
                            Original-payer/account association review, for transfer review
                            <input name="payerReviewReference" maxLength={200} autoComplete="off" />
                          </label>
                          <label>
                            Original retained refund-policy review, for authorization
                            <input
                              name="policyReviewReference"
                              maxLength={200}
                              autoComplete="off"
                            />
                          </label>
                          <label>
                            Actual full refund code, for completion
                            <input name="refundCode" maxLength={10} autoComplete="off" />
                          </label>
                          <label>
                            Actual refunded KES integer minor units
                            <input name="refundAmountMinor" inputMode="numeric" />
                          </label>
                          <label>
                            Actual refund instant after authorization, explicit offset
                            <input name="refundedAt" />
                          </label>
                          <label>
                            Independent original-payer destination review, for completion
                            <input
                              name="recipientReviewReference"
                              maxLength={200}
                              autoComplete="off"
                            />
                          </label>
                        </>
                      ) : (
                        <>
                          <p>
                            Activate only the exact retained live Paystack evidence above. The
                            command captures its native digest, amount and paid instant; no provider
                            reference or customer-supplied success is accepted.
                          </p>
                          <label>
                            Provider decision
                            <select name="kind" required defaultValue="">
                              <option value="" disabled>
                                Choose reviewed operation
                              </option>
                              <option value="activate_paystack">
                                Activate exact timely transfer
                              </option>
                              {evidence.lateTransferHandling && (
                                <option value="activate_paystack_late">
                                  Activate exact late transfer within original window
                                </option>
                              )}
                            </select>
                          </label>
                        </>
                      )}
                      {evidence.lateTransferHandling && (
                        <label>
                          Separate late-policy review reference, required only for late activation
                          <input name="lateReviewReference" maxLength={200} autoComplete="off" />
                        </label>
                      )}
                      <label>
                        Reviewed period start, explicit offset
                        <input name="periodStartsAt" />
                      </label>
                      <label>
                        Reviewed calendar-month end, explicit offset
                        <input name="periodEndsAt" />
                      </label>
                      <label>
                        Period review reference
                        <input name="periodReviewReference" maxLength={200} autoComplete="off" />
                      </label>
                      <label>
                        Actual reconciliation review reference
                        <input name="reviewReference" required maxLength={200} autoComplete="off" />
                      </label>
                      <label>
                        Independent conflict review reference
                        <input
                          name="conflictReviewReference"
                          required
                          maxLength={200}
                          autoComplete="off"
                        />
                      </label>
                      {evidence.record.method === "mpesa_till" && (
                        <label>
                          Rejection reason
                          <select name="reason">
                            <option value="record_not_found">Actual record not found</option>
                            <option value="details_mismatch">Details mismatch</option>
                            <option value="duplicate_transfer">Duplicate transfer</option>
                            <option value="outside_due_policy">Outside due policy</option>
                          </select>
                        </label>
                      )}
                      <label>
                        <input type="checkbox" name="actualReview" required /> I reviewed actual
                        account evidence and personal/customer conflicts, not a screenshot or
                        customer assertion.
                      </label>
                      <button type="submit">Stage exact reviewed command</button>
                    </fieldset>
                  </form>
                </>
              )}
            {staged && staged.kind !== "cost_save" && (
              <>
                <p>
                  Staged {staged.kind} for {staged.reference}; reviews remain private and expire
                  with this read.
                </p>
                <button
                  type="button"
                  disabled={busy || locked}
                  onClick={() =>
                    void perform("factors", { kind: "record", reference: staged.reference })
                  }
                >
                  Load own factors explicitly
                </button>
                <form ref={verification} onSubmit={verify}>
                  <fieldset disabled={busy || locked || !factors.length}>
                    <legend>Fresh own exact-command TOTP</legend>
                    <label>
                      Own factor
                      <select name="factor" required>
                        {factors.map((id) => (
                          <option key={id} value={id}>
                            {id}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Own TOTP
                      <input
                        name="code"
                        required
                        pattern="[0-9]{6}"
                        maxLength={6}
                        autoComplete="off"
                      />
                    </label>
                    <button type="submit">Commit exact reviewed record</button>
                  </fieldset>
                </form>
              </>
            )}
          </article>
        )}
      </div>
    </section>
  );
}
