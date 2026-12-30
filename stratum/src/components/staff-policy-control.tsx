"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import {
  staffPolicyCommand,
  staffPolicyDocument,
  staffPolicyReply,
} from "@/lib/staff-policy-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";

const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});
type Document = z.infer<typeof staffPolicyDocument>;

/** Explicit own-identity staff policy review before private admission; no mount-time reads or implicit acceptance.
 * @param enabled Reviewed isolated runtime availability only, not an authority or success assertion.
 * @remarks Documents/factors/codes/checks clear on hiding. Interrupted acceptance locks writes without claiming rollback.
 * Native exact IDs/digests/current factor/revocation remain authoritative. No admission cookie is issued here.
 */
export function StaffPolicyControl({ enabled }: { enabled: boolean }) {
  const [documents, setDocuments] = useState<Document[]>([]),
    [factors, setFactors] = useState<{ id: string }[]>([]);
  const [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false),
    [privacyAcknowledged, setPrivacyAcknowledged] = useState(false);
  const [message, setMessage] = useState(
    "Start with the authenticator linked to your staff account.",
  );
  const code = useRef<HTMLInputElement>(null),
    factor = useRef<HTMLSelectElement>(null);
  const pending = useRef<AbortController | null>(null),
    generation = useRef(0),
    mutating = useRef(false),
    uncertain = useRef(false);
  const clear = useCallback(() => {
    setDocuments([]);
    setFactors([]);
    setTermsAccepted(false);
    setPrivacyAcknowledged(false);
    if (code.current) code.current.value = "";
    if (factor.current) factor.current.value = "";
  }, []);
  useEffect(() => {
    const hide = () => {
      generation.current++;
      if (pending.current && mutating.current) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Interrupted acknowledgement: outcome unknown. Do not repeat it.");
      } else if (!uncertain.current)
        setMessage("Private documents and inputs cleared. Request them again explicitly.");
      pending.current?.abort();
      pending.current = null;
      mutating.current = false;
      clear();
      setBusy(false);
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
    };
  }, [clear]);
  async function perform(action: "factors" | "documents" | "accept") {
    if (
      !enabled ||
      pending.current ||
      document.visibilityState !== "visible" ||
      (action === "accept" && uncertain.current)
    )
      return;
    const enteredCode = code.current?.value ?? "",
      enteredFactor = factor.current?.value ?? "";
    if (code.current) code.current.value = "";
    if (
      action !== "factors" &&
      (!/^\d{6}$/.test(enteredCode) || !factors.some((item) => item.id === enteredFactor))
    ) {
      setMessage("Select a loaded own verified factor and enter fresh six-digit TOTP.");
      return;
    }
    const terms = documents.find((item) => item.kind === "terms"),
      privacy = documents.find((item) => item.kind === "privacy");
    if (action === "accept" && (!terms || !privacy || !termsAccepted || !privacyAcknowledged)) {
      setMessage("Read both current documents and explicitly select both acknowledgements.");
      return;
    }
    const command =
      action === "accept" && terms && privacy
        ? staffPolicyCommand.parse({
            kind: "accept",
            termsId: terms.id,
            termsDigest: terms.digest,
            privacyId: privacy.id,
            privacyDigest: privacy.digest,
            termsAccepted: true,
            privacyAcknowledged: true,
          })
        : null;
    const controller = new AbortController(),
      current = ++generation.current;
    pending.current = controller;
    mutating.current = false;
    setBusy(true);
    const timer = setTimeout(() => controller.abort(), 45000);
    let attempted = false;
    try {
      const ready = await staffBoundedJson(
        "/api/staff-policy",
        { method: "GET" },
        controller.signal,
      );
      if (ready.status !== 200) throw new Error("Unavailable.");
      const csrf = preparation.parse(ready.body).csrf;
      if (controller.signal.aborted || current !== generation.current)
        throw new Error("Interrupted.");
      const form = new URLSearchParams({ action, csrf });
      if (action !== "factors") {
        form.set("code", enteredCode);
        form.set("factor_id", enteredFactor);
      }
      if (command) form.set("command", JSON.stringify(command));
      mutating.current = action === "accept";
      attempted = true;
      const response = await staffBoundedJson(
        "/api/staff-policy",
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
          body: form,
        },
        controller.signal,
        2_097_152,
      );
      if (current !== generation.current) return;
      if (action === "factors" && response.status === 200) {
        const loaded = factorReply.parse(response.body).factors;
        if (new Set(loaded.map((item) => item.id)).size !== loaded.length)
          throw new Error("Invalid factors.");
        setFactors(loaded);
        setMessage(
          "Own verified factors loaded. Reading documents and accepting them are separate explicit TOTP requests.",
        );
        return;
      }
      const reply = staffPolicyReply.parse(response.body);
      if (
        (reply.state !== "denied" && reply.state !== "unknown" && response.status !== 200) ||
        (reply.state === "unknown" && response.status !== 503)
      )
        throw new Error("Invalid acknowledgement.");
      if (reply.state === "documents" && action === "documents") {
        for (const item of reply.documents) {
          const hashed = new Uint8Array(
            await crypto.subtle.digest("SHA-256", new TextEncoder().encode(item.body)),
          );
          if (
            Array.from(hashed, (value) => value.toString(16).padStart(2, "0")).join("") !==
            item.digest
          )
            throw new Error("Invalid document digest.");
        }
        if (controller.signal.aborted || current !== generation.current) return;
        setDocuments(reply.documents);
        setTermsAccepted(false);
        setPrivacyAcknowledged(false);
        setMessage(
          reply.documents.every((item) => item.accepted)
            ? "Both policies are already confirmed. Return to verification."
            : "Read both policies, tick the boxes and enter a new code to confirm.",
        );
      } else if (
        reply.state === "accepted" &&
        action === "accept" &&
        command &&
        reply.termsId === command.termsId &&
        reply.privacyId === command.privacyId
      ) {
        setDocuments(documents.map((item) => ({ ...item, accepted: true })));
        setTermsAccepted(false);
        setPrivacyAcknowledged(false);
        setMessage(
          "Exact current staff acknowledgements committed. No private access was issued. Return to MFA and request admission separately.",
        );
      } else if (reply.state === "unknown" && action === "accept") {
        uncertain.current = true;
        setLocked(true);
        clear();
        setMessage(
          "Acknowledgement unknown. Do not repeat it; explicit current-document reads can show retained native acceptance flags.",
        );
      } else if (reply.state === "denied") {
        clear();
        setMessage(
          "Request denied. Current membership, factor, policy or revocation may have changed; no acceptance is confirmed.",
        );
      } else throw new Error("Wrong policy purpose.");
    } catch {
      if (current !== generation.current) return;
      clear();
      if (action === "accept" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage("Acknowledgement unknown. No automatic retry or admission is permitted.");
      } else
        setMessage(
          "Staff documents unavailable or unconfirmed. No acceptance was recorded by this read.",
        );
    } finally {
      clearTimeout(timer);
      if (current === generation.current) {
        pending.current = null;
        mutating.current = false;
        setBusy(false);
      }
    }
  }
  if (!enabled)
    return (
      <aside className="setup-note" role="status">
        <strong>Policy review isn’t connected yet</strong>
        <p>
          Ask the workspace owner to check staff policy access in Settings. No code is needed here
          yet.
        </p>
      </aside>
    );
  return (
    <section className="staff-form" aria-label="Staff policies" aria-busy={busy}>
      <p role="status" aria-live="polite">
        {message}
      </p>
      <button type="button" disabled={busy} onClick={() => void perform("factors")}>
        {busy
          ? "Please wait…"
          : factors.length
            ? "Refresh authenticators"
            : "Find my authenticator"}
      </button>
      {factors.length > 0 && (
        <>
          <label>
            Authenticator
            <select ref={factor} disabled={busy}>
              <option value="">Select your authenticator</option>
              {factors.map((item, i) => (
                <option key={item.id} value={item.id}>
                  Authenticator {i + 1} · {item.id.slice(-6)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Six-digit code
            <input
              ref={code}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              disabled={busy}
            />
          </label>
          <button type="button" disabled={busy} onClick={() => void perform("documents")}>
            Verify and view policies
          </button>
        </>
      )}
      {documents.map((item) => (
        <article key={item.id}>
          <h2>{item.title}</h2>
          <p>
            {item.kind} · version {item.version} · effective {item.effectiveAt} ·{" "}
            {item.accepted ? "native acknowledgement recorded" : "not yet acknowledged"}
          </p>
          <div className="inquiry-plain-text">{item.body}</div>
          <p className="small-note">SHA-256: {item.digest}</p>
        </article>
      ))}
      {documents.length === 2 && (
        <fieldset disabled={!enabled || busy || locked || documents.every((item) => item.accepted)}>
          <legend>Explicit current-document acknowledgements</legend>
          <label>
            <input
              type="checkbox"
              checked={termsAccepted}
              onChange={(event) => setTermsAccepted(event.target.checked)}
            />
            I accept the displayed current staff terms.
          </label>
          <label>
            <input
              type="checkbox"
              checked={privacyAcknowledged}
              onChange={(event) => setPrivacyAcknowledged(event.target.checked)}
            />
            I acknowledge the displayed current staff privacy notice.
          </label>
          <button
            type="button"
            disabled={!termsAccepted || !privacyAcknowledged}
            onClick={() => void perform("accept")}
          >
            Confirm both with a new code
          </button>
        </fieldset>
      )}
      <p className="small-note">After confirming, return to verification to open your workspace.</p>
    </section>
  );
}
