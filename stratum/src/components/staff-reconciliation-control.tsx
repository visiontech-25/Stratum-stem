"use client";
import { useEffect, useRef, useState } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import { staffReconciliationReply } from "@/lib/staff-reconciliation-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";
const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
type Boundary = Extract<z.infer<typeof staffReconciliationReply>, { state: "boundary" }>;

/** Explicit own stale-handle reconciliation, not replacement admission or credentials/MFA recovery.
 * @param enabled Configuration-only availability; native same-identity checks remain authoritative.
 * @remarks Hiding clears evidence, interrupted revocation locks mutation. No mount request/retry or automatic redirect.
 */
export function StaffReconciliationControl({ enabled }: { enabled: boolean }) {
  const [boundary, setBoundary] = useState<Boundary | null>(null),
    [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [message, setMessage] = useState(
    "No session boundary requested. Explicitly read your current own native boundary.",
  );
  const pending = useRef<AbortController | null>(null),
    generation = useRef(0),
    mutating = useRef(false),
    uncertain = useRef(false);
  useEffect(() => {
    const hide = () => {
      generation.current++;
      if (pending.current && mutating.current) {
        uncertain.current = true;
        setLocked(true);
      }
      pending.current?.abort();
      pending.current = null;
      setBoundary(null);
      setBusy(false);
      mutating.current = false;
      setMessage(
        uncertain.current
          ? "Interrupted revocation: outcome unknown. Do not repeat the submission."
          : "Private boundary cleared. Read again explicitly; no session was renewed.",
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
  }, []);
  async function perform(action: "read" | "revoke") {
    if (
      !enabled ||
      pending.current ||
      document.visibilityState !== "visible" ||
      (action === "revoke" && (uncertain.current || !boundary))
    )
      return;
    if (
      action === "revoke" &&
      !window.confirm(
        "Revoke this current own Auth-session boundary and its private handles? This cannot renew/recover the old handle. A successful provider sign-out requires a new sign-in and separate policy/MFA admission.",
      )
    )
      return;
    const controller = new AbortController(),
      current = ++generation.current;
    pending.current = controller;
    mutating.current = false;
    setBusy(true);
    const timer = setTimeout(() => controller.abort(), 45000);
    let attempted = false;
    try {
      const ready = await staffBoundedJson(
        "/api/staff-reconciliation",
        { method: "GET" },
        controller.signal,
      );
      if (ready.status !== 200) throw new Error("Unavailable.");
      const csrf = preparation.parse(ready.body).csrf;
      if (controller.signal.aborted || current !== generation.current)
        throw new Error("Interrupted.");
      mutating.current = action === "revoke";
      attempted = true;
      const response = await staffBoundedJson(
        "/api/staff-reconciliation",
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
          body: new URLSearchParams({ action, csrf }),
        },
        controller.signal,
      );
      if (current !== generation.current) return;
      const reply = staffReconciliationReply.parse(response.body);
      if (
        (reply.state === "unknown" && response.status !== 503) ||
        (["boundary", "revoked"].includes(reply.state) && response.status !== 200) ||
        (reply.state === "denied" && response.status < 400)
      )
        throw new Error("Invalid receipt.");
      if (reply.state === "boundary" && action === "read") {
        setBoundary(reply);
        setMessage(
          reply.sessionRevoked
            ? "Current own Auth-session boundary is durably denied. It cannot admit another handle."
            : reply.admission === "retained"
              ? "An admission fence is retained for this Auth session. Lost/expired/inactive handles cannot restart its eight-hour clock."
              : "No factor-bound admission recorded for this current Auth session. This is not policy acceptance, MFA verification or admission authority.",
        );
      } else if (reply.state === "revoked" && action === "revoke") {
        setBoundary(null);
        setLocked(true);
        uncertain.current = true;
        setMessage(
          reply.providerAcknowledged
            ? "Private denial committed and Auth acknowledged local sign-out. Follow sign-in navigation for the same identity; request policy/MFA admission separately."
            : "Private denial committed; Auth sign-out was not acknowledged. Cookie removal is not provider revocation. Use the MFA screen’s explicit pre-admission sign-out; do not request a replacement handle.",
        );
      } else if (reply.state === "unknown" && action === "revoke") {
        setBoundary(null);
        uncertain.current = true;
        setLocked(true);
        setMessage(
          "Revocation outcome unknown. Do not repeat it; explicit own-boundary reads can reconcile retained native denial.",
        );
      } else if (reply.state === "denied") {
        setBoundary(null);
        setMessage(
          "Denied/unavailable. No session recovery, new handle or credential change is confirmed.",
        );
      } else throw new Error("Wrong reconciliation purpose.");
    } catch {
      if (current !== generation.current) return;
      setBoundary(null);
      if (action === "revoke" && attempted) {
        uncertain.current = true;
        setLocked(true);
        setMessage(
          "Revocation unconfirmed. This submission is locked; no retry or clock renewal is permitted.",
        );
      } else
        setMessage(
          "Own native boundary unavailable. No cleanup, revocation or admission is confirmed.",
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
  return (
    <section className="staff-form" aria-label="Own session reconciliation" aria-busy={busy}>
      <p role="status" aria-live="polite">
        {message}
      </p>
      {!enabled && (
        <p>
          Own-session reconciliation is disabled pending native SQL, same-identity revocation and
          isolated Free runtime reviews.
        </p>
      )}
      <button type="button" disabled={!enabled || busy} onClick={() => void perform("read")}>
        Read current own session boundary
      </button>
      <button
        type="button"
        disabled={!enabled || busy || locked || !boundary}
        onClick={() => void perform("revoke")}
      >
        Revoke current own session and request local Auth sign-out
      </button>
      <p>
        No password/email/factor reset, universal MFA bypass, identity linking, membership change,
        owner replacement or new private handle occurs here. Credential/factor loss uses a reviewed
        supported same-UUID recovery process, never delete/recreate by matching email.
      </p>
    </section>
  );
}
