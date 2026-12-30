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
const policyInputs = [
  ["version", "New policy version", 80],
  ["timezone", "Time zone (e.g. Africa/Nairobi)", 80],
  ["instructions", "Customer payment instructions", 2000],
  ["periodPolicy", "Monthly service period", 2000],
  ["refundPolicy", "Refund terms", 2000],
  ["lateTransferPolicy", "Late payments", 2000],
  ["noticePreferencePolicy", "Receipt and notification preferences", 1000],
  ["reviewReference", "New private review reference", 200],
] as const;
type Security = Extract<z.infer<typeof billingSettingsReply>, { state: "policy" }>["security"];
const factorReply = staffFactorProjection.extend({ state: z.literal("factors") });
/** Explicit fixed native billing policy control; no mount read, defaults, credentials or automatic publication.
 * @param enabled Reviewed capability availability, not current cofounder authority.
 * Five-minute/hide/pagehide/restore cleanup and exact one-use TOTP apply. Unknown changes stay locked.
 */
export function BillingSettingsControl({
  enabled,
  noticesOnly = false,
}: {
  enabled: boolean;
  noticesOnly?: boolean;
}) {
  const [security, setSecurity] = useState<Security | null>(null);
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
    setSecurity(null);
    setStaged(null);
    setFactors([]);
    setBusy(false);
    if (!locked) setMessage("Private policy cleared.");
  }
  const clearDraft = useCallback(() => {
    for (const field of Array.from(draft.current?.elements ?? [])) {
      if (field instanceof HTMLInputElement && field.type === "checkbox") {
        field.checked = field.defaultChecked = false;
      } else if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
        field.value = field.defaultValue = "";
      } else if (field instanceof HTMLSelectElement) {
        for (const item of Array.from(field.options)) item.defaultSelected = false;
        field.value = "";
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
    setSecurity(null);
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
      if (reply.state === "committed") {
        setMessage(
          `Version ${reply.record.version} ${reply.record.state}. Reload to see the latest history.`,
        );
        return;
      }
      setSecurity(reply.security);
      setRecord(noticesOnly ? null : reply.record);
      setRead(true);
      deadline.current = Date.now() + 300000;
      expiry.current = setTimeout(clear, 300000);
      if (region.current) region.current.hidden = false;
      setMessage(
        uncertain.current
          ? "Check the history. Do not repeat the unconfirmed change."
          : "Private details clear after five minutes or when you leave this tab.",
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
      const tillNumber = String(values.get("tillNumber") ?? "");
      if (tillNumber !== values.get("confirmTill")) {
        setMessage("The Till numbers don’t match. Check both against your merchant account.");
        return;
      }
      const late = values.get("lateMinutes");
      const fields = billingSettingsFields.parse({
        policy: {
          ...Object.fromEntries(
            policyInputs.map(([key]) => [key, String(values.get(key) ?? "").trim()]),
          ),
          tillNumber,
          dueMinutes: Number(values.get("dueMinutes")),
          periodRule: "reviewed_explicit_calendar_month",
          receiptDelivery: values.get("receiptDelivery"),
          ...(late
            ? {
                lateTransferHandling: {
                  rule: "reviewed_calendar_month",
                  maximumMinutes: Number(late),
                },
              }
            : {}),
          ...(values.has("refund")
            ? { refundHandling: { rule: "reviewed_full_unactivated_manual" } }
            : {}),
        },
        manualEnabled: values.get("manual") === "on",
        paystackEnabled: record?.fields.paystackEnabled ?? false,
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
  if (!enabled)
    return (
      <aside className="setup-note" role="status">
        <strong>M-Pesa settings need a billing connection</strong>
        <p>
          <a className="text-link" href="/setup#billing">
            Check billing setup
          </a>
        </p>
      </aside>
    );
  return (
    <section className="staff-form" aria-label="M-Pesa billing policy">
      <div className="staff-actions">
        <button type="button" disabled={busy} onClick={() => void perform("read")}>
          {busy ? "Please wait…" : noticesOnly ? "Check Till changes" : "Load billing settings"}
        </button>
        {read && (
          <button type="button" onClick={clear}>
            Clear details
          </button>
        )}
      </div>
      <p role="status">{message}</p>
      <div ref={region} hidden={!read}>
        {security && (
          <aside className="setup-note">
            <strong>Published Till: {security.activeTill ?? "None"}</strong>
            <p>Report an unfamiliar change immediately. This history cannot be dismissed.</p>
            <h3>Recent payment settings changes</h3>
            {security.history.length === 0 ? (
              <p>No changes recorded.</p>
            ) : (
              <ol className="security-history">
                {security.history.map((item) => (
                  <li key={item.version}>
                    <strong>
                      #{item.version} · {item.action.slice(7)} · Till {item.till}
                    </strong>
                    <br />
                    <time dateTime={item.at}>
                      {new Date(item.at).toLocaleString("en-KE", { timeZone: "Africa/Nairobi" })}{" "}
                      EAT
                    </time>
                    <br />
                    Staff ID: {item.actor}
                  </li>
                ))}
              </ol>
            )}
          </aside>
        )}
        {!noticesOnly && security && !locked && (
          <>
            {record && !staged && (
              <>
                <PolicySummary
                  fields={record.fields}
                  title={`Version ${record.version} · ${record.state}`}
                />
                <div className="staff-actions">
                  {record.state === "draft" &&
                    (security.owner || security.ownDraft ? (
                      <p>Another non-owner cofounder must approve this draft.</p>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => stage({ kind: "policy_approve", version: record.version })}
                      >
                        Review approval
                      </button>
                    ))}
                  {record.state === "approved" &&
                    (security.owner ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => stage({ kind: "policy_publish", version: record.version })}
                      >
                        Review publication
                      </button>
                    ) : (
                      <p>Waiting for the owner to publish.</p>
                    ))}
                  {record.published && security.owner && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => stage({ kind: "policy_withdraw", version: record.version })}
                    >
                      Withdraw published settings
                    </button>
                  )}
                </div>
              </>
            )}
            {!staged && (
              <form key={record?.version ?? 0} ref={draft} onSubmit={save}>
                <fieldset disabled={busy || locked || !!staged}>
                  <legend>New billing policy</legend>
                  <label>
                    M-Pesa Buy Goods Till number
                    <input
                      name="tillNumber"
                      required
                      inputMode="numeric"
                      pattern="[0-9]{5,10}"
                      maxLength={10}
                      autoComplete="off"
                    />
                  </label>
                  <label>
                    Confirm Till number
                    <input
                      name="confirmTill"
                      required
                      inputMode="numeric"
                      pattern="[0-9]{5,10}"
                      maxLength={10}
                      autoComplete="off"
                    />
                  </label>
                  {policyInputs.map(([name, label, max]) => (
                    <label key={name}>
                      {label}
                      <input
                        name={name}
                        required
                        maxLength={max}
                        defaultValue={
                          name === "version" || name === "reviewReference"
                            ? ""
                            : (record?.fields.policy[name] ?? "")
                        }
                      />
                    </label>
                  ))}
                  <label>
                    Payment due in minutes (5–43,200)
                    <input
                      name="dueMinutes"
                      type="number"
                      min={5}
                      max={43200}
                      required
                      defaultValue={record?.fields.policy.dueMinutes}
                    />
                  </label>
                  <label>
                    Receipt delivery
                    <select
                      required
                      name="receiptDelivery"
                      defaultValue={record?.fields.policy.receiptDelivery ?? ""}
                    >
                      <option value="">Choose a channel</option>
                      <option value="account_only">Customer account only</option>
                      <option value="verified_email">Verified email</option>
                    </select>
                  </label>
                  <label>
                    Late payment window in minutes (optional, up to 43,200)
                    <input
                      name="lateMinutes"
                      type="number"
                      min={1}
                      max={43200}
                      defaultValue={record?.fields.policy.lateTransferHandling?.maximumMinutes}
                    />
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      name="refund"
                      defaultChecked={!!record?.fields.policy.refundHandling}
                    />{" "}
                    Allow reviewed full refunds for unactivated manual payments only
                  </label>
                  <label>
                    <input
                      name="manual"
                      type="checkbox"
                      defaultChecked={record?.fields.manualEnabled ?? false}
                    />{" "}
                    M-Pesa Buy Goods for new agreements
                  </label>
                  <label>
                    <input
                      name="renewal"
                      type="checkbox"
                      defaultChecked={record?.fields.renewalEnabled ?? false}
                    />
                    Allow customer-initiated renewals after a completed period
                  </label>
                  <button type="submit">Review draft</button>
                </fieldset>
              </form>
            )}
            {staged && (
              <>
                <h3>Confirm {staged.kind.slice(7).replace("save", "draft")}</h3>
                {staged.kind === "policy_withdraw" ? (
                  <p>
                    Withdraw the current publication (Till {security.activeTill}). Existing
                    agreements won’t change.
                  </p>
                ) : (
                  <PolicySummary
                    fields={staged.kind === "policy_save" ? staged.fields : record!.fields}
                    title="Check these details before confirming"
                  />
                )}
                <button type="button" disabled={busy} onClick={() => void perform("factors")}>
                  Find my authenticator
                </button>
                {factors.length > 0 && (
                  <form ref={verifyForm} onSubmit={verify}>
                    <fieldset disabled={busy}>
                      <legend>Verify this change</legend>
                      <label>
                        Authenticator
                        <select name="factor" required>
                          {factors.map((id, index) => (
                            <option key={id} value={id}>
                              Authenticator {index + 1} · {id.slice(-6)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Six-digit code
                        <input
                          name="code"
                          required
                          pattern="[0-9]{6}"
                          maxLength={6}
                          inputMode="numeric"
                          autoComplete="one-time-code"
                        />
                      </label>
                      <button type="submit">Confirm change</button>
                    </fieldset>
                  </form>
                )}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function PolicySummary({
  fields,
  title,
}: {
  fields: BillingSettingsRecord["fields"];
  title: string;
}) {
  const policy = fields.policy;
  return (
    <section className="settings-card">
      <h3>{title}</h3>
      <strong>Buy Goods Till {policy.tillNumber}</strong>
      <p>
        Due in {policy.dueMinutes} minutes · Receipts:{" "}
        {policy.receiptDelivery === "verified_email" ? "Verified email" : "Account only"}
      </p>
      <p>
        M-Pesa: {fields.manualEnabled ? "On" : "Off"} · Renewal:{" "}
        {fields.renewalEnabled ? "On" : "Off"} · Paystack: {fields.paystackEnabled ? "On" : "Off"}
      </p>
      <p>
        Late payment window:{" "}
        {policy.lateTransferHandling
          ? `${policy.lateTransferHandling.maximumMinutes} minutes`
          : "None"}
        . Reviewed full refunds:{" "}
        {policy.refundHandling ? "Allowed for unactivated manual payments" : "Off"}.
      </p>
      <dl>
        {policyInputs.map(([key, label]) => (
          <div key={key}>
            <dt>{label.replace(/^New /, "")}</dt>
            <dd>{policy[key]}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
