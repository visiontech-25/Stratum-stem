"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import {
  invitationAcceptanceLink,
  invitationAcceptanceReply,
  invitationAcceptanceSubmission,
} from "@/lib/invitation-acceptance-contract";
import { staffFactorProjection } from "@/lib/staff-factor-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";

const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorReply = staffFactorProjection.extend({ state: z.literal("factors") });
type Review = Extract<z.infer<typeof invitationAcceptanceReply>, { state: "review" }>;
type Link = z.infer<typeof invitationAcceptanceLink>;

/** Stages only the mailed fragment in memory; explicit requests review/accept the exact signed intended identity.
 * @param enabled Reviewed isolated acceptance availability, not membership/authority.
 * @param enrollmentEnabled Reviewed initial own-factor availability, not permission to reset an existing factor.
 * @remarks No mount-time requests, storage, clipboard, bearer query or automatic acceptance. Hiding clears
 * token/documents/factors/codes; ambiguous verification/activation locks mutation. Admission remains separate.
 */
export function InvitationAcceptanceControl({
  enabled,
  enrollmentEnabled,
}: {
  enabled: boolean;
  enrollmentEnabled: boolean;
}) {
  const [review, setReview] = useState<Review | null>(null),
    [factors, setFactors] = useState<{ id: string }[]>([]);
  const [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false),
    [privacyAcknowledged, setPrivacyAcknowledged] = useState(false);
  const [showEnrollment, setShowEnrollment] = useState(false);
  const [message, setMessage] = useState(
    "Reopen the mailed invitation after separate sign-in. No invitation request has been made.",
  );
  const link = useRef<Link | null>(null),
    code = useRef<HTMLInputElement>(null),
    factor = useRef<HTMLSelectElement>(null);
  const pending = useRef<AbortController | null>(null),
    generation = useRef(0),
    mutating = useRef(false),
    uncertain = useRef(false),
    completed = useRef(false);
  const clearReview = useCallback(() => {
    setReview(null);
    setFactors([]);
    setTermsAccepted(false);
    setPrivacyAcknowledged(false);
    setShowEnrollment(false);
    if (code.current) code.current.value = "";
    if (factor.current) factor.current.value = "";
  }, []);
  useEffect(() => {
    const stage = () => {
      const fragment = window.location.hash;
      if (!fragment) return;
      // Strip credentials from this history entry before parsing; never place them in state, links or requests automatically.
      const unexpectedQuery = Boolean(window.location.search);
      window.history.replaceState(window.history.state, "", "/invitation/accept");
      if (
        pending.current ||
        uncertain.current ||
        completed.current ||
        document.visibilityState !== "visible"
      )
        return;
      clearReview();
      link.current = null;
      setReady(false);
      const match =
        /^#([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.([A-Za-z0-9_-]{43})$/i.exec(
          fragment,
        );
      const parsed =
        match && !unexpectedQuery
          ? invitationAcceptanceLink.safeParse({ id: match[1], token: match[2] })
          : null;
      if (!parsed?.success) {
        setMessage(
          "Invalid invitation fragment. Request a genuine current mailed link; no data was requested.",
        );
        return;
      }
      link.current = parsed.data;
      setReady(true);
      setMessage(
        "Invitation fragment staged only in memory and removed from the address bar. Explicitly review it using your signed-in intended identity.",
      );
    };
    const hide = () => {
      generation.current++;
      if (pending.current && mutating.current) {
        uncertain.current = true;
        setLocked(true);
      }
      pending.current?.abort();
      pending.current = null;
      mutating.current = false;
      link.current = null;
      setReady(false);
      clearReview();
      setBusy(false);
      setMessage(
        completed.current
          ? "Acceptance acknowledged. Request private admission separately."
          : uncertain.current
            ? "Acceptance outcome unknown. Do not repeat verification or activation; request controlled reconciliation."
            : "Invitation and private inputs cleared. Reopen the mailed link to make another explicit read.",
      );
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") hide();
    };
    stage();
    window.addEventListener("hashchange", stage);
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("hashchange", stage);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", visibility);
      invalidateGeneration(generation);
      pending.current?.abort();
    };
  }, [clearReview]);
  async function perform(action: "review" | "factors" | "accept") {
    if (
      !enabled ||
      pending.current ||
      document.visibilityState !== "visible" ||
      completed.current ||
      (action === "accept" && uncertain.current)
    )
      return;
    const selected = link.current;
    if (!selected) {
      setMessage("Reopen the exact mailed link; no token is retained after hiding or leaving.");
      return;
    }
    const enteredCode = code.current?.value ?? "",
      enteredFactor = factor.current?.value ?? "";
    if (code.current) code.current.value = "";
    const terms = review?.documents.find((item) => item.kind === "terms"),
      privacy = review?.documents.find((item) => item.kind === "privacy");
    if (
      action === "accept" &&
      (!review ||
        review.id !== selected.id ||
        !terms ||
        !privacy ||
        !termsAccepted ||
        !privacyAcknowledged ||
        !/^\d{6}$/.test(enteredCode) ||
        !factors.some((item) => item.id === enteredFactor) ||
        Date.parse(review.expiresAt) <= Date.now())
    ) {
      setMessage(
        "Read the current invitation/documents, select both acknowledgements and a loaded own factor, then enter fresh six-digit TOTP.",
      );
      return;
    }
    const command =
      action === "accept" && review && terms && privacy
        ? invitationAcceptanceSubmission.parse({
            kind: "accept",
            id: review.id,
            version: review.version,
            termsId: terms.id,
            termsDigest: terms.digest,
            privacyId: privacy.id,
            privacyDigest: privacy.digest,
            termsAccepted: true,
            privacyAcknowledged: true,
          })
        : null;
    if (
      action === "accept" &&
      !window.confirm(
        "Accept this exact displayed invitation/access and current staff terms/privacy? Your Auth identity is preserved. Private admission is a separate request.",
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
      const prepared = await staffBoundedJson(
        "/api/invitation-acceptance",
        { method: "GET" },
        controller.signal,
      );
      if (prepared.status !== 200) throw new Error("Unavailable.");
      const csrf = preparation.parse(prepared.body).csrf;
      if (controller.signal.aborted || current !== generation.current || link.current !== selected)
        throw new Error("Interrupted.");
      const form = new URLSearchParams({ action, csrf, link: JSON.stringify(selected) });
      if (command) {
        form.set("command", JSON.stringify(command));
        form.set("code", enteredCode);
        form.set("factor_id", enteredFactor);
      }
      mutating.current = action === "accept";
      attempted = true;
      const response = await staffBoundedJson(
        "/api/invitation-acceptance",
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
        setFactors(loaded);
        setMessage(
          loaded.length
            ? "Own verified factors loaded. A fresh own TOTP can elevate AAL1 and authorize exact acceptance in one request."
            : "No own verified TOTP factor found. Use the separate reviewed initial setup below; never reset an existing factor.",
        );
        return;
      }
      const reply = invitationAcceptanceReply.parse(response.body);
      if (
        (reply.state === "unknown" && response.status !== 503) ||
        (reply.state === "denied" && response.status < 400) ||
        (!["denied", "unknown"].includes(reply.state) && response.status !== 200)
      )
        throw new Error("Invalid receipt.");
      if (reply.state === "review" && action === "review" && reply.id === selected.id) {
        const now = Date.now();
        if (
          Date.parse(reply.expiresAt) <= now ||
          reply.documents.some((item) => item.accepted || Date.parse(item.effectiveAt) > now) ||
          (reply.targetKind === "cofounder" &&
            (reply.role !== "editor" || reply.sections.length !== 0))
        )
          throw new Error("Invalid pending review.");
        for (const item of reply.documents) {
          const bytes = new Uint8Array(
            await crypto.subtle.digest("SHA-256", new TextEncoder().encode(item.body)),
          );
          if (
            Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("") !==
            item.digest
          )
            throw new Error("Document digest mismatch.");
        }
        if (controller.signal.aborted || current !== generation.current) return;
        clearReview();
        setReview(reply);
        setMessage(
          "Exact own invitation and current staff documents loaded. Review the proposed access and both documents; neither acknowledgement is preselected.",
        );
      } else if (
        reply.state === "accepted" &&
        action === "accept" &&
        command &&
        review &&
        reply.id === command.id &&
        reply.version === command.version + 1 &&
        reply.termsId === command.termsId &&
        reply.privacyId === command.privacyId &&
        reply.targetKind === review.targetKind &&
        reply.role === review.role &&
        [...reply.sections].sort().join(",") === [...review.sections].sort().join(",")
      ) {
        completed.current = true;
        link.current = null;
        setReady(false);
        clearReview();
        setLocked(true);
        setMessage(
          "Exact invitation, native membership and current staff acknowledgements committed. Your identity/customer history was preserved. No private handle was issued; request MFA admission separately.",
        );
      } else if (reply.state === "unknown" && action === "accept") {
        uncertain.current = true;
        setLocked(true);
        link.current = null;
        setReady(false);
        clearReview();
        setMessage(
          "Verification or activation outcome unknown. Do not repeat it. Controlled reconciliation must establish native membership/acceptance evidence first.",
        );
      } else if (reply.state === "denied") {
        clearReview();
        setMessage(
          "Denied: exact identity, token, inviter, current documents, version or factor may have changed. No acceptance is confirmed.",
        );
      } else throw new Error("Wrong acceptance purpose.");
    } catch {
      if (current !== generation.current) return;
      clearReview();
      if (action === "accept" && attempted) {
        uncertain.current = true;
        setLocked(true);
        link.current = null;
        setReady(false);
        setMessage(
          "Acceptance outcome unknown. Do not repeat TOTP or activation; interrupted browser requests are not rollback.",
        );
      } else
        setMessage(
          "Own invitation evidence unavailable or unconfirmed. Sign in separately, then reopen the current mailed link.",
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
    <section
      className="staff-form"
      aria-label="Own intended staff invitation acceptance"
      aria-busy={busy}
    >
      <p role="status" aria-live="polite">
        {message}
      </p>
      {!enabled && (
        <p>
          Acceptance remains disabled pending native SQL/MFA/legal and isolated Free runtime
          reviews. Do not submit credentials or codes in this preview.
        </p>
      )}
      <button
        type="button"
        disabled={!enabled || !ready || busy || locked}
        onClick={() => void perform("review")}
      >
        Read my exact invitation and current staff documents
      </button>
      {review && (
        <>
          <p>
            Proposed membership: {review.targetKind} · role: {review.role} · version:{" "}
            {review.version} · expires: {review.expiresAt}
          </p>
          <p>
            Restricted sections: {review.sections.length ? review.sections.join(", ") : "none"}.
            Native access rules remain independent.
          </p>
          {review.documents.map((item) => (
            <article key={item.id}>
              <h2>{item.title}</h2>
              <p>
                {item.kind} · version {item.version} · effective {item.effectiveAt}
              </p>
              <div className="inquiry-plain-text">{item.body}</div>
              <p className="small-note">SHA-256: {item.digest}</p>
            </article>
          ))}
          <button
            type="button"
            disabled={!enabled || !ready || busy || locked}
            onClick={() => void perform("factors")}
          >
            Load own verified TOTP factors
          </button>
          <label>
            Own authenticator
            <select ref={factor} disabled={!enabled || busy || locked}>
              <option value="">Select a factor</option>
              {factors.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.id}
                </option>
              ))}
            </select>
          </label>
          <label>
            Fresh six-digit TOTP
            <input
              ref={code}
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              disabled={!enabled || busy || locked}
            />
          </label>
          <fieldset disabled={!enabled || busy || locked}>
            <legend>Explicit current acknowledgements</legend>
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
              disabled={!termsAccepted || !privacyAcknowledged || !factors.length}
              onClick={() => void perform("accept")}
            >
              Accept exact invitation — fresh own TOTP
            </button>
          </fieldset>
          <button
            type="button"
            disabled={!enrollmentEnabled || busy || locked}
            onClick={() => setShowEnrollment((value) => !value)}
          >
            Show separate initial own authenticator setup
          </button>
        </>
      )}
      {showEnrollment && (
        <>
          <p>
            Setup runs on a separate page so enrollment and acceptance cannot share this control.
            Leaving clears the bearer. After native factor verification, reopen the mailed link and
            explicitly read the invitation/factors; acceptance uses another fresh TOTP.
          </p>
          <a className="text-link" href="/staff-enrollment">
            Open separate initial own authenticator setup
          </a>
        </>
      )}
      <p>
        Leaving for Google/password sign-in clears this staged token. Finish the existing
        sign-in/PKCE flow, then reopen the mailed link. Nothing stores or redirects the bearer
        through sign-in.
      </p>
    </section>
  );
}
