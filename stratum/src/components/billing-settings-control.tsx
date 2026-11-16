"use client";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import {
  billingSettingsCommand,
  billingSettingsFields,
  billingSettingsReply,
  type BillingSettingsCommand,
  type BillingSettingsRecord,
} from "@/lib/billing-settings-contract";
import { staffFactorProjection } from "@/lib/staff-factor-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";

const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorReply = staffFactorProjection.extend({ state: z.literal("factors") });
/** Explicit fixed native billing policy control; no mount read, defaults, credentials or automatic publication.
 * @param enabled Reviewed capability availability, not current cofounder authority.
 * Five-minute/hide/pagehide/restore cleanup and exact one-use TOTP apply. Unknown changes stay locked.
 */
export function BillingSettingsControl({ enabled }: { enabled: boolean }) {
  const [configuration, setConfiguration] = useState(enabled);
  const [read, setRead] = useState(false),
    [record, setRecord] = useState<BillingSettingsRecord | null>(null);
  const [staged, setStaged] = useState<BillingSettingsCommand | null>(null),
    [factors, setFactors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false),
    [message, setMessage] = useState("Private policy cleared.");
  const region = useRef<HTMLDivElement>(null),
    draft = useRef<HTMLFormElement>(null),
    verifyForm = useRef<HTMLFormElement>(null);
  const pending = useRef<AbortController | null>(null),
    generation = useRef(0),
    attempted = useRef(false),
    uncertain = useRef(false),
    deadline = useRef(0);
  const expiry = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Configuration changes discard records without discarding uncertain-write protection.
  if (configuration !== enabled) {
    setConfiguration(enabled);
    setRead(false);
    setRecord(null);
    setStaged(null);
    setFactors([]);
    setBusy(false);
    if (!locked) setMessage("Private policy cleared.");
  }
  const clearDraft = useCallback(() => {
    draft.current?.reset();
    const input = draft.current?.elements.namedItem("policy");
    if (input instanceof HTMLTextAreaElement) {
      input.value = "";
      input.defaultValue = "";
    }
    for (const name of ["manual", "paystack", "renewal"]) {
      const choice = draft.current?.elements.namedItem(name);
      if (choice instanceof HTMLInputElement) {
        choice.checked = false;
        choice.defaultChecked = false;
      }
    }
  }, []);
  const resetVerification = useCallback(() => {
    verifyForm.current?.reset();
  }, []);
  const presentation = useCallback(() => {
    if (region.current) region.current.hidden = true;
    clearDraft();
    verifyForm.current?.reset();
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = null;
    deadline.current = 0;
    setRead(false);
    setRecord(null);
    setStaged(null);
    setFactors([]);
  }, [clearDraft]);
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
        ? "Policy change unknown. Read explicitly; do not repeat publication or a save."
        : "Private policy cleared.",
    );
  }, [presentation]);
  useEffect(() => {
    // Initial state is empty; changed configuration resets state before DOM capabilities are cleared.
    const element = region.current;
    if (element) element.hidden = true;
    clearDraft();
    resetVerification();
    deadline.current = 0;
    if (expiry.current) clearTimeout(expiry.current);
    expiry.current = null;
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
        setMessage("Policy change unknown. Read explicitly; do not repeat publication or a save.");
      }
      invalidateGeneration(generation);
      pending.current?.abort();
      pending.current = null;
      attempted.current = false;
      if (element) element.hidden = true;
      clearDraft();
      resetVerification();
      if (expiry.current) clearTimeout(expiry.current);
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", restored);
    };
  }, [clear, clearDraft, resetVerification, enabled]);
  async function perform(
    action: "read" | "factors" | "change",
    command?: BillingSettingsCommand,
    code?: string,
    factor?: string,
  ) {
    if (
      !enabled ||
      pending.current ||
      document.visibilityState !== "visible" ||
      (action !== "read" && (uncertain.current || !read || deadline.current <= Date.now()))
    )
      return;
    const before = record,
      lifetime = deadline.current,
      parsed = command ? billingSettingsCommand.parse(command) : null;
    const controller = new AbortController(),
      own = ++generation.current;
    pending.current = controller;
    attempted.current = false;
    setBusy(true);
    if (action === "factors") {
      clearDraft();
      verifyForm.current?.reset();
      setFactors([]);
    } else presentation();
    const current = () =>
      pending.current === controller &&
      generation.current === own &&
      !controller.signal.aborted &&
      document.visibilityState === "visible";
    const timeout = setTimeout(() => controller.abort(), 30000);
    try {
      const prepared = await staffBoundedJson(
        "/api/billing/settings",
        { method: "GET" },
        controller.signal,
      );
      if (!current() || prepared.status !== 200 || (action !== "read" && lifetime <= Date.now()))
        throw new Error();
      const body = new URLSearchParams({ action, csrf: preparation.parse(prepared.body).csrf });
      if (action === "change" && parsed) {
        body.set("command", JSON.stringify(parsed));
        body.set("code", code ?? "");
        body.set("factor_id", factor ?? "");
      }
      attempted.current = action === "change";
      const response = await staffBoundedJson(
        "/api/billing/settings",
        {
          method: "POST",
          body,
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        },
        controller.signal,
      );
      if (!current()) throw new Error();
      if (action === "factors") {
        if (response.status !== 200 || lifetime <= Date.now()) throw new Error();
        const ids = factorReply.parse(response.body).factors.map((item) => item.id);
        if (new Set(ids).size !== ids.length) throw new Error();
        setFactors(ids);
        setMessage(
          "Own factors loaded; policy and staged command still expire with the original read.",
        );
        return;
      }
      const reply = billingSettingsReply.parse(response.body);
      if (reply.state === "unknown") {
        if (action !== "change" || response.status !== 503) throw new Error();
        uncertain.current = true;
        setLocked(true);
        setMessage("Policy COMMIT unknown. Do not repeat.");
        return;
      }
      if (reply.state === "denied") {
        if (![400, 401, 403, 409, 413, 415, 429, 503].includes(response.status)) throw new Error();
        presentation();
        setMessage("Policy request denied. No publication or withdrawal is inferred.");
        return;
      }
      if (response.status !== 200) throw new Error();
      if (action === "change") {
        if (
          !parsed ||
          reply.state !== "committed" ||
          reply.operation !== parsed.kind ||
          reply.record.version !== parsed.version + 1 ||
          reply.record.state !==
            (
              {
                policy_save: "draft",
                policy_approve: "approved",
                policy_publish: "published",
                policy_withdraw: "withdrawn",
              } as const
            )[parsed.kind] ||
          JSON.stringify(reply.record.fields) !==
            JSON.stringify(parsed.kind === "policy_save" ? parsed.fields : before?.fields) ||
          reply.record.published !==
            (parsed.kind === "policy_publish"
              ? true
              : parsed.kind === "policy_withdraw"
                ? false
                : (before?.published ?? false))
        )
          throw new Error();
      } else if (reply.state !== "policy") throw new Error();
      setRecord(reply.record);
      setRead(true);
      deadline.current = Date.now() + 300000;
      expiry.current = setTimeout(clear, 300000);
      if (region.current) region.current.hidden = false;
      setMessage(
        reply.state === "committed"
          ? "Native policy change acknowledged. Publication affects new agreements only and does not configure provider accounts, activate credentials or rewrite transfers."
          : "Private current policy read. A draft does not replace the independent publication.",
      );
    } catch {
      if (generation.current === own) {
        presentation();
        if (attempted.current) {
          uncertain.current = true;
          setLocked(true);
        }
        setMessage(
          attempted.current
            ? "Policy outcome unknown; cancellation is not rollback. Do not repeat."
            : "Policy read unavailable; absence is not inferred.",
        );
      }
    } finally {
      clearTimeout(timeout);
      if (pending.current === controller) {
        pending.current = null;
        attempted.current = false;
        setBusy(false);
      }
    }
  }
  function stage(command: BillingSettingsCommand) {
    if (
      !read ||
      deadline.current <= Date.now() ||
      locked ||
      pending.current ||
      !window.confirm(
        "Stage this exact policy command? Genuine method/account/timezone/refund/late/preferences reviews must exist. Publication never configures accounts or changes old agreements.",
      )
    )
      return;
    setStaged(billingSettingsCommand.parse(command));
    setFactors([]);
    clearDraft();
    verifyForm.current?.reset();
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      const values = new FormData(event.currentTarget);
      const fields = billingSettingsFields.parse({
        policy: JSON.parse(String(values.get("policy") ?? "")),
        manualEnabled: values.get("manual") === "on",
        paystackEnabled: values.get("paystack") === "on",
        renewalEnabled: values.get("renewal") === "on",
      });
      stage({ kind: "policy_save", version: record?.version ?? 0, fields });
    } catch {
      setMessage(
        "Supply the complete genuinely reviewed strict policy; no default business facts are provided.",
      );
    }
  }
  function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!staged || deadline.current <= Date.now()) return;
    const values = new FormData(event.currentTarget),
      code = String(values.get("code") ?? ""),
      factor = String(values.get("factor") ?? "");
    event.currentTarget.reset();
    if (!/^\d{6}$/.test(code) || !factors.includes(factor)) return;
    void perform("change", staged, code, factor);
  }
  return (
    <section aria-label="Reviewed billing policy">
      <p>
        Source only, unverified. Only current cofounders may use this fixed policy capability. No
        live-money or provider activation is authorized here.
      </p>
      {!enabled && (
        <p>Reviewed isolated billing configuration unavailable. No request can be made.</p>
      )}
      <button type="button" disabled={!enabled || busy} onClick={() => void perform("read")}>
        Read private billing policy explicitly
      </button>
      <button type="button" onClick={clear}>
        Clear private policy
      </button>
      <p role="status">{message}</p>
      <div ref={region} hidden={!read}>
        {record ? (
          <>
            <p>
              Version {record.version} · {record.state} · independent publication{" "}
              {record.published ? "retained" : "absent"}.
            </p>
            <pre>{JSON.stringify(record.fields, null, 2)}</pre>
            <button type="button" disabled={busy || locked || !!staged} onClick={clearDraft}>
              Clear local draft
            </button>
          </>
        ) : (
          <p>No policy record returned. Initial fields must be genuinely supplied, not seeded.</p>
        )}
        <form key={record?.version ?? 0} ref={draft} onSubmit={save}>
          <fieldset disabled={busy || locked || !!staged}>
            <legend>New genuinely reviewed policy draft</legend>
            <label>
              Strict policy JSON
              <textarea
                name="policy"
                required
                maxLength={18000}
                rows={14}
                defaultValue={record ? JSON.stringify(record.fields.policy, null, 2) : ""}
              />
            </label>
            <p>
              Required fields: version, timezone, dueMinutes, tillNumber, instructions,
              periodPolicy, refundPolicy, lateTransferPolicy, noticePreferencePolicy,
              reviewReference, periodRule and receiptDelivery. periodRule is
              reviewed_explicit_calendar_month; receiptDelivery is account_only or verified_email.
              Use a new version and genuine review for every save. Optional lateTransferHandling
              must contain only rule: reviewed_calendar_month and maximumMinutes: a reviewed integer
              from 1 to 43200 after dueAt. Omission grants no late activation; prose must describe
              the actual agreed window. It applies only to new agreements, never retroactively or as
              refund authority. Optional refundHandling contains only rule:
              reviewed_full_unactivated_manual. That rule permits separately reviewed full refunds
              to the original payer only for unactivated manual transfers; absence grants none.
              Refund prose must match the actual policy. Authorization does not send money, and
              completion requires a different reviewer and actual refund-account evidence.
            </p>
            <label>
              <input
                name="manual"
                type="checkbox"
                defaultChecked={record?.fields.manualEnabled ?? false}
              />{" "}
              Reviewed manual method for new agreements; retained choices do not change
            </label>
            <label>
              <input
                name="paystack"
                type="checkbox"
                defaultChecked={record?.fields.paystackEnabled ?? false}
              />{" "}
              Paystack card checkout; Google Pay needs separate merchant enablement and review
            </label>
            <label>
              <input
                name="renewal"
                type="checkbox"
                defaultChecked={record?.fields.renewalEnabled ?? false}
              />{" "}
              Reviewed customer-initiated renewal after completed period; never automatic charge
            </label>
            <button type="submit">Stage new policy draft</button>
          </fieldset>
        </form>
        {record && (
          <div className="button-row">
            <button
              type="button"
              disabled={busy || locked || !!staged || record.state !== "draft"}
              onClick={() => stage({ kind: "policy_approve", version: record.version })}
            >
              Stage approval
            </button>
            <button
              type="button"
              disabled={busy || locked || !!staged || record.state !== "approved"}
              onClick={() => stage({ kind: "policy_publish", version: record.version })}
            >
              Stage publication for new agreements
            </button>
            <button
              type="button"
              disabled={busy || locked || !!staged || !record.published}
              onClick={() => stage({ kind: "policy_withdraw", version: record.version })}
            >
              Stage withdrawal; retain agreements/evidence
            </button>
          </div>
        )}
        {staged && (
          <>
            <p>
              Staged {staged.kind} at version {staged.version}. It expires with the original private
              read.
            </p>
            <button type="button" disabled={busy || locked} onClick={() => void perform("factors")}>
              Load own verified factors
            </button>
            <form ref={verifyForm} onSubmit={verify}>
              <fieldset disabled={busy || locked || !factors.length}>
                <legend>Fresh own exact-policy TOTP</legend>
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
                  <input name="code" required pattern="[0-9]{6}" maxLength={6} autoComplete="off" />
                </label>
                <button type="submit">Commit exact policy command</button>
              </fieldset>
            </form>
          </>
        )}
      </div>
    </section>
  );
}
