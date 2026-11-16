"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import {
  customerEligibilityCommand,
  customerEligibilityRecord,
  customerEligibilityReply,
  type CustomerEligibilityCommand,
} from "@/lib/customer-eligibility-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";
const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});
type Eligibility = z.infer<typeof customerEligibilityRecord>;

/** Explicit exact-identity independent review/revocation control; no mount reads, guessed expiry or account grants.
 * @param enabled Reviewed isolated runtime availability, not proof of eligibility or permission.
 * @remarks Own loaded factors, exact version, fresh TOTP and genuine review confirmation are required per write.
 * Private presentation expires after five minutes and clears on hiding; unknown mutations remain locked even after subsequent reads.
 */
export function CustomerEligibilityControl({ enabled }: { enabled: boolean }) {
  const [current, setCurrent] = useState<Eligibility | null>(null),
    [factors, setFactors] = useState<{ id: string }[]>([]);
  const [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [message, setMessage] = useState(
    "No customer identity requested. Enter the exact confirmed native UUID and read explicitly.",
  );
  const target = useRef<HTMLInputElement>(null),
    reference = useRef<HTMLInputElement>(null),
    expiry = useRef<HTMLInputElement>(null);
  const reviewed = useRef<HTMLInputElement>(null),
    code = useRef<HTMLInputElement>(null),
    factor = useRef<HTMLSelectElement>(null);
  const pending = useRef<AbortController | null>(null),
    generation = useRef(0),
    mutating = useRef(false),
    uncertain = useRef(false);
  const presentation = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearDraft = useCallback(() => {
    setFactors([]);
    for (const input of [reference, expiry, code]) if (input.current) input.current.value = "";
    if (reviewed.current) reviewed.current.checked = false;
    if (factor.current) factor.current.value = "";
  }, []);
  const clear = useCallback(() => {
    setCurrent(null);
    clearDraft();
    if (target.current) target.current.value = "";
    if (presentation.current) clearTimeout(presentation.current);
    presentation.current = null;
  }, [clearDraft]);
  useEffect(() => {
    const hide = () => {
      generation.current++;
      if (pending.current && mutating.current) {
        uncertain.current = true;
        setLocked(true);
      }
      pending.current?.abort();
      pending.current = null;
      mutating.current = false;
      clear();
      setBusy(false);
      setMessage(
        uncertain.current
          ? "Interrupted eligibility change: outcome unknown. Do not repeat it."
          : "Private identity, eligibility and review inputs cleared. Read again explicitly.",
      );
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") hide();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      invalidateGeneration(generation);
      pending.current?.abort();
      if (presentation.current) clearTimeout(presentation.current);
    };
  }, [clear]);
  function show(snapshot: Eligibility) {
    setCurrent(snapshot);
    clearDraft();
    if (presentation.current) clearTimeout(presentation.current);
    presentation.current = setTimeout(() => {
      generation.current++;
      if (pending.current && mutating.current) {
        uncertain.current = true;
        setLocked(true);
      }
      pending.current?.abort();
      pending.current = null;
      mutating.current = false;
      clear();
      setBusy(false);
      setMessage(
        uncertain.current
          ? "Presentation expired during an unconfirmed change. Mutation remains locked; do not retry."
          : "Five-minute private presentation expired. Read the identity explicitly again.",
      );
    }, 300000);
  }
  async function perform(
    action: "read" | "factors" | "change",
    command?: CustomerEligibilityCommand,
  ) {
    if (
      !enabled ||
      pending.current ||
      document.visibilityState !== "visible" ||
      (action === "change" && uncertain.current)
    )
      return;
    const parsedId = z.string().uuid().safeParse(target.current?.value.trim());
    if (!parsedId.success) {
      setMessage(
        "Enter the exact existing confirmed native Auth UUID; an email or account reference is not authority.",
      );
      return;
    }
    const id = parsedId.data.toLowerCase(),
      before = current;
    const enteredCode = code.current?.value ?? "",
      selectedFactor = factor.current?.value ?? "";
    if (code.current) code.current.value = "";
    if (action !== "read" && (!before || before.id !== id)) {
      setMessage(
        "Read this exact identity and current eligibility before requesting factors or changing it.",
      );
      return;
    }
    if (action === "change") {
      if (
        !command ||
        !before ||
        command.id !== id ||
        command.version !== before.version ||
        reviewed.current?.checked !== true ||
        !/^\d{6}$/.test(enteredCode) ||
        !factors.some((item) => item.id === selectedFactor) ||
        (command.kind === "review" &&
          (command.policyVersion !== before.currentPolicyVersion ||
            Date.parse(command.expiresAt) <= Date.now())) ||
        (command.kind === "revoke" && (!before.record || before.record.revokedAt !== null))
      ) {
        setMessage(
          "Confirm genuine independent review, exact current identity/version, a loaded own factor and fresh six-digit TOTP. Review expiry must be explicitly future.",
        );
        return;
      }
      if (
        !window.confirm(
          `${command.kind === "review" ? "Record reviewed adult eligibility" : "Revoke eligibility"} for ${before.email} (${id}), exact version ${before.version}? Existing identity/history is retained. This does not create an account, record consent or grant staff access.`,
        )
      )
        return;
    }
    const controller = new AbortController(),
      version = ++generation.current;
    pending.current = controller;
    mutating.current = false;
    setBusy(true);
    const timer = setTimeout(() => controller.abort(), 45000);
    let attempted = false;
    try {
      const ready = await staffBoundedJson(
        "/api/customer-eligibility",
        { method: "GET" },
        controller.signal,
      );
      if (ready.status !== 200) throw new Error("Unavailable.");
      const csrf = preparation.parse(ready.body).csrf;
      if (version !== generation.current || controller.signal.aborted)
        throw new Error("Interrupted.");
      const form = new URLSearchParams({ action, csrf, id });
      if (command) {
        form.set("command", JSON.stringify(customerEligibilityCommand.parse(command)));
        form.set("code", enteredCode);
        form.set("factor_id", selectedFactor);
      }
      mutating.current = action === "change";
      attempted = true;
      const response = await staffBoundedJson(
        "/api/customer-eligibility",
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
          body: form,
        },
        controller.signal,
      );
      if (version !== generation.current) return;
      if (action === "factors" && response.status === 200) {
        const loaded = factorReply.parse(response.body).factors;
        if (new Set(loaded.map((item) => item.id)).size !== loaded.length)
          throw new Error("Invalid factors.");
        setFactors(loaded);
        setMessage(
          "Own verified factors loaded. Review authority and exact target version are still checked natively for every write.",
        );
        return;
      }
      const reply = customerEligibilityReply.parse(response.body);
      if (
        (reply.state === "unknown" && response.status !== 503) ||
        (["eligibility", "committed"].includes(reply.state) && response.status !== 200) ||
        (reply.state === "denied" && response.status < 400)
      )
        throw new Error("Invalid receipt status.");
      if (reply.state === "eligibility" && action === "read" && reply.id === id) {
        if (
          (reply.record &&
            (Date.parse(reply.record.verifiedAt) > Date.now() ||
              (reply.record.revokedAt !== null &&
                Date.parse(reply.record.revokedAt) > Date.now()))) ||
          (reply.eligible && (!reply.record || Date.parse(reply.record.expiresAt) <= Date.now()))
        )
          throw new Error("Invalid eligibility clock.");
        show(reply);
        setMessage(
          uncertain.current
            ? "Current eligibility read. Prior submission remains unknown and locked; this read is not a retry authorization."
            : "Exact native identity and current eligibility loaded. No review or grant occurred by reading.",
        );
      } else if (
        reply.state === "committed" &&
        action === "change" &&
        command &&
        before &&
        reply.operation === command.kind &&
        reply.eligibility.id === id &&
        reply.eligibility.email === before.email &&
        reply.eligibility.version === before.version + 1 &&
        reply.eligibility.record &&
        (command.kind === "review"
          ? reply.eligibility.eligible &&
            reply.eligibility.record.revokedAt === null &&
            reply.eligibility.record.policyVersion === command.policyVersion &&
            reply.eligibility.record.reviewReference === command.reviewReference &&
            Date.parse(reply.eligibility.record.expiresAt) === Date.parse(command.expiresAt)
          : !reply.eligibility.eligible &&
            reply.eligibility.record.revokedAt !== null &&
            before.record !== null &&
            reply.eligibility.record.policyVersion === before.record.policyVersion &&
            reply.eligibility.record.reviewReference === before.record.reviewReference &&
            reply.eligibility.record.verifiedAt === before.record.verifiedAt &&
            reply.eligibility.record.expiresAt === before.record.expiresAt)
      ) {
        show(reply.eligibility);
        setMessage(
          "Exact eligibility change acknowledged with previous evidence, immutable history and audit retained. No customer account, consent or staff grant was created.",
        );
      } else if (reply.state === "unknown" && action === "change") {
        uncertain.current = true;
        setLocked(true);
        clear();
        setMessage(
          "Eligibility outcome unknown. Do not repeat it; controlled native evidence reconciliation is required.",
        );
      } else if (reply.state === "denied") {
        clear();
        setMessage(
          "Denied. Current identity, policy, version, independent authority or own factor may have changed. No eligibility change confirmed.",
        );
      } else throw new Error("Wrong eligibility purpose.");
    } catch {
      if (version !== generation.current) return;
      clear();
      if (action === "change" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage(
          "Eligibility change unconfirmed. Mutation locked; no automatic retry permitted.",
        );
      } else
        setMessage(
          "Private identity or own-factor request unavailable. No eligibility change confirmed.",
        );
    } finally {
      clearTimeout(timer);
      if (version === generation.current) {
        pending.current = null;
        mutating.current = false;
        setBusy(false);
      }
    }
  }
  function change(kind: "review" | "revoke") {
    if (!current) return;
    const parsed = customerEligibilityCommand.safeParse(
      kind === "review"
        ? {
            kind,
            id: current.id,
            version: current.version,
            policyVersion: current.currentPolicyVersion,
            reviewReference: reference.current?.value,
            expiresAt: expiry.current?.value.trim(),
          }
        : {
            kind,
            id: current.id,
            version: current.version,
            reviewReference: reference.current?.value,
          },
    );
    if (!parsed.success) {
      setMessage(
        "Enter a genuine bounded private review reference. Review requires the current policy and an explicit ISO expiry with timezone; revocation requires an existing record.",
      );
      return;
    }
    void perform("change", parsed.data);
  }
  return (
    <section className="staff-form" aria-label="Independent customer eligibility" aria-busy={busy}>
      <p role="status" aria-live="polite">
        {message}
      </p>
      {!enabled && (
        <p>
          Requests disabled pending native SQL, isolated Free runtime, own-MFA and genuine
          adult-review procedure reviews.
        </p>
      )}
      <label>
        Exact existing confirmed Auth UUID
        <input
          ref={target}
          autoComplete="off"
          spellCheck={false}
          maxLength={36}
          disabled={!enabled || busy}
          onChange={() => {
            setCurrent(null);
            clearDraft();
            if (presentation.current) clearTimeout(presentation.current);
            presentation.current = null;
          }}
        />
      </label>
      <button type="button" disabled={!enabled || busy} onClick={() => void perform("read")}>
        Read this exact identity’s eligibility
      </button>
      {current && (
        <>
          <dl>
            <dt>Confirmed native email</dt>
            <dd>{current.email}</dd>
            <dt>Auth UUID</dt>
            <dd>{current.id}</dd>
            <dt>Eligibility version</dt>
            <dd>{current.version}</dd>
            <dt>Current reviewed policy</dt>
            <dd>{current.currentPolicyVersion ?? "No current policy — new review unavailable"}</dd>
            <dt>Native eligibility at read</dt>
            <dd>{current.eligible ? "Current reviewed eligibility" : "Not currently eligible"}</dd>
          </dl>
          {current.record && (
            <dl>
              <dt>Recorded review policy</dt>
              <dd>{current.record.policyVersion}</dd>
              <dt>Supported basis</dt>
              <dd>{current.record.basis}</dd>
              <dt>Private evidence reference</dt>
              <dd>{current.record.reviewReference}</dd>
              <dt>Verified at</dt>
              <dd>{current.record.verifiedAt}</dd>
              <dt>Explicit expiry</dt>
              <dd>{current.record.expiresAt}</dd>
              <dt>Revoked at</dt>
              <dd>{current.record.revokedAt ?? "Not revoked"}</dd>
            </dl>
          )}
          <p>
            This is a snapshot, not ongoing access authority. Native policy, clocks, identity and
            revocation are checked again before any change.
          </p>
          <fieldset disabled={!enabled || busy || locked}>
            <legend>Genuine independent review — exact version {current.version}</legend>
            <label>
              Private review/change evidence reference
              <input ref={reference} autoComplete="off" maxLength={200} />
            </label>
            <label>
              Explicit reviewed eligibility expiry — ISO date/time with timezone
              <input ref={expiry} autoComplete="off" spellCheck={false} maxLength={64} />
            </label>
            <label>
              <input ref={reviewed} type="checkbox" />I completed the authorized independent review
              for this exact identity and decision; this reference points to genuine evidence. No
              child/guardian exception is being granted.
            </label>
            <button type="button" onClick={() => void perform("factors")}>
              Load own verified TOTP factors
            </button>
            <label>
              Own authenticator
              <select ref={factor}>
                <option value="">Select own factor</option>
                {factors.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Fresh six-digit TOTP
              <input ref={code} inputMode="numeric" autoComplete="off" maxLength={6} />
            </label>
            <button
              type="button"
              disabled={current.currentPolicyVersion === null}
              onClick={() => change("review")}
            >
              Record exact reviewed adult eligibility — fresh own TOTP
            </button>
            <button
              type="button"
              disabled={!current.record || current.record.revokedAt !== null}
              onClick={() => change("revoke")}
            >
              Revoke exact eligibility — fresh own TOTP
            </button>
          </fieldset>
        </>
      )}
      <p>
        Review and revocation retain the exact Auth identity and original evidence. No
        deletion/recreation, automatic account activation, optional consent, staff membership or
        inferred legal approval.
      </p>
    </section>
  );
}
