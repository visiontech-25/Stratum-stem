"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import { QRCodeSVG } from "qrcode.react";
import { staffEnrollmentReply, staffEnrollmentSetup } from "@/lib/staff-enrollment-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";

const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
type Evidence = Extract<z.infer<typeof staffEnrollmentReply>, { state: "enrollment" | "eligible" }>;
type Setup = z.infer<typeof staffEnrollmentSetup>;

/** Explicit initial own-factor setup; no mount reads, QR markup, clipboard, browser storage or automatic retries.
 * @param enabled Configuration-only availability, never membership or enrollment authority.
 * @remarks Hiding removes the secret/code/evidence. Interrupted mutations lock writes; read/settle cannot reenroll or verify again.
 */
export function StaffEnrollmentControl({ enabled }: { enabled: boolean }) {
  const [evidence, setEvidence] = useState<Evidence | null>(null),
    [setup, setSetup] = useState<Setup | null>(null);
  const [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false),
    [stored, setStored] = useState(false);
  const [message, setMessage] = useState(
    "No enrollment requested. Explicitly read initial own-factor eligibility first.",
  );
  const code = useRef<HTMLInputElement>(null),
    pending = useRef<AbortController | null>(null);
  const generation = useRef(0),
    mutating = useRef(false),
    uncertain = useRef(false);
  const clear = useCallback(() => {
    setEvidence(null);
    setSetup(null);
    setStored(false);
    if (code.current) code.current.value = "";
  }, []);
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
          ? "Interrupted enrollment: outcome unknown. Do not repeat enrollment or verification."
          : "Private setup data cleared. The secret cannot be fetched again. Read retained evidence explicitly.",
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
    };
  }, [clear]);
  async function perform(action: "read" | "start" | "verify" | "settle") {
    if (
      !enabled ||
      pending.current ||
      document.visibilityState !== "visible" ||
      (["start", "verify"].includes(action) && uncertain.current)
    )
      return;
    const enteredCode = code.current?.value ?? "";
    if (code.current) code.current.value = "";
    if (action === "start" && evidence?.state !== "eligible") return;
    if (
      action === "verify" &&
      (evidence?.state !== "enrollment" ||
        evidence.phase !== "unverified" ||
        !stored ||
        !/^\d{6}$/.test(enteredCode))
    ) {
      setMessage(
        "Confirm that this setup is stored in your authenticator and enter its fresh six-digit code.",
      );
      return;
    }
    if (
      action === "start" &&
      !window.confirm(
        "Create the first own TOTP factor once? The manual secret is shown only in this response. Lost setup or unconfirmed verification requires controlled assistance, not reenrollment.",
      )
    )
      return;
    const selected =
      evidence?.state === "enrollment" ? { id: evidence.id, version: evidence.version } : null;
    const controller = new AbortController(),
      current = ++generation.current;
    pending.current = controller;
    mutating.current = false;
    setBusy(true);
    const timer = setTimeout(() => controller.abort(), 60000);
    let attempted = false;
    try {
      const ready = await staffBoundedJson(
        "/api/staff-enrollment",
        { method: "GET" },
        controller.signal,
      );
      if (ready.status !== 200) throw new Error("Unavailable.");
      const csrf = preparation.parse(ready.body).csrf;
      if (controller.signal.aborted || current !== generation.current)
        throw new Error("Interrupted.");
      const form = new URLSearchParams({ action, csrf });
      if (action === "verify") {
        form.set("target", JSON.stringify(selected));
        form.set("code", enteredCode);
      }
      setSetup(null);
      mutating.current = action !== "read";
      attempted = true;
      const response = await staffBoundedJson(
        "/api/staff-enrollment",
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
          body: form,
        },
        controller.signal,
      );
      if (current !== generation.current) return;
      if (action === "start" && response.status === 200) {
        const result = staffEnrollmentSetup.parse(response.body);
        setSetup(result);
        setStored(false);
        setEvidence({
          state: "enrollment",
          id: result.id,
          version: 2,
          phase: "unverified",
          factorId: result.factorId,
          challengeId: null,
        });
        setMessage(
          "Own manual setup acknowledged. Store this secret in your authenticator privately; it is never returned again. Verification is a separate one-shot request.",
        );
        return;
      }
      const reply = staffEnrollmentReply.parse(response.body);
      if (
        (reply.state === "unknown" && response.status !== 503) ||
        (reply.state !== "unknown" && reply.state !== "denied" && response.status !== 200) ||
        (reply.state === "denied" && response.status < 400)
      )
        throw new Error("Receipt mismatch.");
      if (reply.state === "unknown") {
        uncertain.current = true;
        setLocked(true);
        clear();
        setMessage(
          "Outcome unknown. Do not repeat enrollment or verification. Native evidence reads and explicit settlement never retry Auth.",
        );
      } else if (reply.state === "denied") {
        clear();
        setMessage(
          "Denied. No enrollment success is confirmed; current membership, native issuance, existing factor or revocation may prevent initial setup.",
        );
      } else {
        if (
          action === "start" ||
          ((action === "verify" || action === "settle") &&
            (reply.state !== "enrollment" || reply.phase !== "verified")) ||
          (action === "verify" && reply.state === "enrollment" && reply.id !== selected?.id)
        )
          throw new Error("Wrong enrollment purpose.");
        setEvidence(reply);
        setStored(false);
        setMessage(
          reply.state === "eligible"
            ? "Native initial enrollment eligibility observed. Start is a separate explicit one-time operation."
            : reply.phase === "verified"
              ? "Native own-factor verification committed. Staff policy acknowledgement and private admission remain separate; no membership or private handle was granted."
              : reply.phase === "unverified"
                ? "Own unverified factor retained. The secret cannot be redisplayed. Verify only if it was already stored privately in your authenticator."
                : "A reservation or attempted verification is retained. Do not repeat Auth. Explicit settlement works only for the exact native-verified bound challenge and an AAL2 identity.",
        );
      }
    } catch {
      if (current !== generation.current) return;
      clear();
      if (action !== "read" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage(
          "Enrollment outcome unknown. Repetition is locked; no automatic Auth retry or private admission is allowed.",
        );
      } else setMessage("Enrollment evidence unavailable. No setup or verification is confirmed.");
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
        <strong>Authenticator setup isn’t connected yet</strong>
        <p>Ask the workspace owner to check staff enrollment in Settings.</p>
      </aside>
    );
  return (
    <section className="staff-form" aria-label="Authenticator setup" aria-busy={busy}>
      <p role="status" aria-live="polite">
        {message}
      </p>
      <button type="button" disabled={busy} onClick={() => void perform("read")}>
        Check setup status
      </button>
      {evidence?.state === "eligible" && (
        <button type="button" disabled={busy || locked} onClick={() => void perform("start")}>
          Create setup QR code
        </button>
      )}
      {setup && (
        <div className="authenticator-setup">
          <h2>Scan with your authenticator</h2>
          <p>
            Choose “Add account” in your app. Scan this code before leaving the page. Keep it
            private.
          </p>
          <QRCodeSVG
            title="Private authenticator setup"
            size={216}
            marginSize={4}
            value={`otpauth://totp/Stratum:Staff-${setup.factorId.slice(-8)}?secret=${setup.secret}&issuer=Stratum&algorithm=SHA1&digits=6&period=30`}
          />
          <details>
            <summary>Can’t scan? Enter the setup key manually</summary>
            <code>{setup.secret}</code>
          </details>
        </div>
      )}
      {evidence?.state === "enrollment" && (
        <p>
          Native phase: {evidence.phase} · version {evidence.version} · reservation {evidence.id}
        </p>
      )}
      {evidence?.state === "enrollment" && evidence.phase === "unverified" && (
        <fieldset disabled={!enabled || busy || locked}>
          <legend>One-shot own-factor verification</legend>
          <label>
            <input
              type="checkbox"
              checked={stored}
              onChange={(event) => setStored(event.target.checked)}
            />
            I have stored this exact setup in my authenticator.
          </label>
          <label>
            Fresh six-digit code
            <input ref={code} inputMode="numeric" autoComplete="off" maxLength={6} />
          </label>
          <button type="button" disabled={!stored} onClick={() => void perform("verify")}>
            Reserve and verify this exact own factor once
          </button>
        </fieldset>
      )}
      <button
        type="button"
        disabled={
          !enabled ||
          busy ||
          evidence?.state !== "enrollment" ||
          !["challenged", "verified"].includes(evidence.phase)
        }
        onClick={() => void perform("settle")}
      >
        Explicit native-only settlement — never repeat Auth
      </button>
      <p>
        Existing verified factors, admission history, expired original Auth sessions and revocation
        cannot use this path as recovery. Lost setup or a rejected/unconfirmed one-shot verification
        requires controlled assistance. No reset, unenrollment or eight-hour handle renewal occurs
        here.
      </p>
    </section>
  );
}
