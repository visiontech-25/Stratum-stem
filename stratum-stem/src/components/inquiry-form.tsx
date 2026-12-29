"use client";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { invalidateGeneration } from "@/lib/invalidate-generation";
import { z } from "zod";
import {
  publicInquiryReply,
  publicInquirySubmission,
  type InquiryPresentation,
} from "@/lib/inquiry-contract";
import {
  prepareInquiryRequest,
  type InquiryRequestKind,
  type InquiryPlanReference,
} from "@/lib/inquiry-request";
import { formatPlanAmount } from "@/lib/public-plan-contract";
import { accountBoundedJson } from "@/lib/account-browser-http";
import { loadAccountTurnstile } from "@/lib/account-turnstile-loader";
import type { AccountTurnstileApi } from "@/lib/account-turnstile-contract";

const preparation = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
  binding: z.string().regex(/^[a-f0-9]{64}$/),
  siteKey: z.string().regex(/^[A-Za-z0-9_-]{20,128}$/),
});

/** Account-free inquiry or explicitly staged contact confirmation. No Auth, uploads or marketing consent.
 * @param requestKind Fixed question/project/Academy/workshop presentation; specialized requests need local review before dispatch.
 * @param confirmation GET only stages a fragment token locally; only explicit POST can consume it.
 * @param selectedPlan Optional public Academy snapshot; included only by an unchecked visitor choice, never authority.
 * @remarks CAPTCHA loads on deliberate submission only. One attempt; unknown outcomes never retry.
 * Hiding clears private drafts/review/token and aborts waits, not durable server effects. Booking requests never reserve slots.
 */
export function InquiryForm({
  access,
  source = "contact",
  confirmation = false,
  requestKind = "question",
  selectedPlan = null,
}: {
  access: InquiryPresentation;
  source?: "contact" | "home";
  confirmation?: boolean;
  requestKind?: InquiryRequestKind;
  selectedPlan?: InquiryPlanReference | null;
}) {
  const id = `inquiry-captcha-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const form = useRef<HTMLFormElement>(null),
    token = useRef<string | null>(null),
    pending = useRef<AbortController | null>(null);
  const generation = useRef(0),
    posted = useRef(false),
    finished = useRef(false),
    widget = useRef<{ api: AccountTurnstileApi; id: string } | null>(null);
  const [busy, setBusy] = useState(false),
    [locked, setLocked] = useState(false),
    [staged, setStaged] = useState(false);
  const [message, setMessage] = useState(
    confirmation ? "Address confirmation is not yet staged." : "No inquiry has been submitted.",
  );
  const reviewed = useRef<ReturnType<typeof publicInquirySubmission.parse> | null>(null);
  const [review, setReview] = useState<ReturnType<typeof publicInquirySubmission.parse> | null>(
    null,
  );
  const requiresReview = !confirmation && requestKind !== "question";
  const presentation = useRef<string | null>(null);
  const selectedPlanIdentity = JSON.stringify(selectedPlan);
  const nonce = access.state === "ready" ? access.nonce : null;
  const identity = JSON.stringify([
    confirmation,
    requestKind,
    source,
    access.state,
    nonce,
    selectedPlanIdentity,
  ]);
  const [renderIdentity, setRenderIdentity] = useState(identity);
  // Prop changes remove private review content before commit; operation locks survive the reset.
  if (renderIdentity !== identity) {
    setRenderIdentity(identity);
    setReview(null);
    setStaged(false);
    setBusy(false);
    if (busy) {
      setLocked(true);
      setMessage(
        "Interrupted operation: outcome unconfirmed. Reload before another attempt; no automatic retry occurs.",
      );
    } else if (!locked)
      setMessage(
        "Private draft, review and confirmation link cleared. Nothing was saved automatically.",
      );
  }
  useEffect(() => {
    const clear = () => {
      generation.current++;
      if (pending.current) {
        finished.current = true;
        setLocked(true);
        setMessage(
          posted.current
            ? "Interrupted submitted operation: outcome unknown. Do not repeat it."
            : "Interrupted preparation; no inquiry POST was dispatched. Reload before another attempt.",
        );
      } else
        setMessage(
          finished.current
            ? "Private presentation cleared. The previous operation's outcome is unchanged; do not repeat it."
            : "Private draft, review and confirmation link cleared. Nothing was saved automatically.",
        );
      pending.current?.abort();
      pending.current = null;
      token.current = null;
      reviewed.current = null;
      setReview(null);
      setStaged(false);
      form.current?.reset();
      setBusy(false);
      if (widget.current) {
        try {
          widget.current.api.remove(widget.current.id);
        } catch {
          /* Local cleanup proves no remote outcome. */
        }
        widget.current = null;
      }
    };
    // Prop changes invalidate reviewed content and any staged capability. A development effect
    // replay must not discard a fragment already removed from the URL on this same presentation.
    const changed = presentation.current !== null && presentation.current !== identity;
    if (changed) {
      invalidateGeneration(generation);
      if (pending.current) finished.current = true;
      pending.current?.abort();
      pending.current = null;
      token.current = null;
      reviewed.current = null;
      form.current?.reset();
      if (widget.current) {
        try {
          widget.current.api.remove(widget.current.id);
        } catch {
          /* Local cleanup proves no remote outcome. */
        }
        widget.current = null;
      }
    }
    presentation.current = identity;
    let staging: ReturnType<typeof setTimeout> | undefined;
    if (confirmation && !changed && !finished.current) {
      if (!token.current) {
        const fragment = window.location.hash.slice(1);
        window.history.replaceState(null, "", "/inquiry/confirm");
        if (/^[A-Za-z0-9_-]{43}$/.test(fragment)) token.current = fragment;
      }
      const own = generation.current;
      // Stage the capability synchronously; publish only its status on the next browser turn.
      // Effect replay can republish the retained token without rereading the removed fragment.
      staging = setTimeout(() => {
        if (generation.current !== own || document.visibilityState !== "visible") return;
        setStaged(token.current !== null);
        setMessage(
          token.current
            ? "Confirmation staged. Continue explicitly to confirm this reply address; no account or history access is granted."
            : "A valid confirmation link is required. No confirmation was consumed.",
        );
      }, 0);
    }
    const visibility = () => {
      if (document.visibilityState !== "visible") clear();
    };
    const restore = (event: PageTransitionEvent) => {
      if (event.persisted) clear();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", restore);
    const expiry = setInterval(clear, 5 * 60 * 1000);
    return () => {
      clearTimeout(staging);
      clearInterval(expiry);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", restore);
      invalidateGeneration(generation);
      pending.current?.abort();
      reviewed.current = null;
      if (widget.current) {
        try {
          widget.current.api.remove(widget.current.id);
        } catch {
          /* Local cleanup only. */
        }
        widget.current = null;
      }
    };
  }, [confirmation, identity]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      access.state !== "ready" ||
      pending.current ||
      finished.current ||
      document.visibilityState !== "visible"
    )
      return;
    let body: URLSearchParams;
    try {
      const data = new FormData(event.currentTarget);
      if (data.get("website")) throw new Error("Invalid form.");
      body = new URLSearchParams({ action: confirmation ? "confirm" : "submit", website: "" });
      if (confirmation) {
        if (!token.current) throw new Error("Missing link.");
        body.set("token", token.current);
      } else {
        const submission =
          requiresReview && reviewed.current
            ? reviewed.current
            : prepareInquiryRequest(
                requestKind,
                data,
                source,
                crypto.randomUUID(),
                data.get("includePlan") === "on" ? selectedPlan : null,
              );
        if (requiresReview && !reviewed.current) {
          reviewed.current = submission;
          setReview(submission);
          setMessage(
            "Review the exact request below. Nothing has been submitted and CAPTCHA has not loaded.",
          );
          return;
        }
        for (const [key, value] of Object.entries(submission)) body.set(key, value);
      }
    } catch {
      setMessage(
        "Check the reply email and bounded request fields. Dates must be valid; a preferred time needs its timezone. Exclude sensitive documents and credentials.",
      );
      return;
    }
    reviewed.current = null;
    setReview(null);
    const controller = new AbortController(),
      current = ++generation.current;
    pending.current = controller;
    posted.current = false;
    setBusy(true);
    const timeout = setTimeout(() => controller.abort(), 45000);
    try {
      setMessage("Preparing protected submission. CAPTCHA has not yet authorized intake.");
      const response = await accountBoundedJson(
        "/api/inquiries",
        { method: "GET" },
        controller.signal,
        10000,
      );
      if (response.status !== 200) throw new Error("Unavailable.");
      const ready = preparation.parse(response.body);
      const api = await loadAccountTurnstile(
        { reviewed: true, nonce: access.nonce },
        controller.signal,
      );
      if (current !== generation.current || controller.signal.aborted)
        throw new Error("Interrupted.");
      const captcha = await new Promise<string>((resolve, reject) => {
        const fail = () => reject(new Error("Verification unavailable."));
        controller.signal.addEventListener("abort", fail, { once: true });
        const complete = (value: string) => {
          controller.signal.removeEventListener("abort", fail);
          if (!controller.signal.aborted && /^[A-Za-z0-9_.-]{1,2048}$/.test(value)) resolve(value);
          else fail();
        };
        try {
          const widgetId = api.render(`#${id}`, {
            sitekey: ready.siteKey,
            action: confirmation ? "inquiry_confirm" : "inquiry_submit",
            cData: ready.binding,
            execution: "execute",
            appearance: "execute",
            retry: "never",
            "refresh-expired": "never",
            "refresh-timeout": "never",
            "response-field": false,
            callback: complete,
            "error-callback": () => {
              fail();
              return true;
            },
            "expired-callback": fail,
            "timeout-callback": fail,
          });
          widget.current = { api, id: widgetId };
          api.execute(`#${id}`);
        } catch {
          fail();
        }
      });
      if (
        controller.signal.aborted ||
        current !== generation.current ||
        document.visibilityState !== "visible"
      )
        throw new Error("Interrupted.");
      body.set("csrf", ready.csrf);
      body.set("captcha", captcha);
      posted.current = true;
      const result = await accountBoundedJson(
        "/api/inquiries",
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
          body,
        },
        controller.signal,
        25000,
      );
      if (
        current !== generation.current ||
        controller.signal.aborted ||
        document.visibilityState !== "visible"
      )
        throw new Error("Interrupted receipt.");
      const reply = publicInquiryReply.parse(result.body);
      if (
        ((reply.state === "received" || reply.state === "confirmed") && result.status !== 200) ||
        (reply.state === "unknown" && result.status !== 503) ||
        (reply.state === "denied" &&
          ![400, 403, 408, 409, 413, 415, 429, 503].includes(result.status)) ||
        (reply.state === "received" && confirmation) ||
        (reply.state === "confirmed" && !confirmation)
      )
        throw new Error("Invalid receipt.");
      finished.current = true;
      setLocked(true);
      form.current?.reset();
      token.current = null;
      setMessage(
        reply.state === "received"
          ? `${requestKind === "project" ? "Project brief request" : requestKind === "academy" ? "Academy booking request" : requestKind === "workshop" ? "Workshop visit request" : "Inquiry"} stored. Receipt: ${reply.receipt}. No slot, project, payment or enrollment is confirmed. This reference grants no read or update access; no automatic email was sent.`
          : reply.state === "confirmed"
            ? "Reply address confirmed for this inquiry only. No message was sent automatically and no account/history access was granted."
            : reply.state === "unknown"
              ? "Submission outcome unknown. Do not repeat it or assume failure; no durable receipt is confirmed here."
              : "Request denied. No submission or confirmation is acknowledged.",
      );
    } catch {
      if (current !== generation.current) return;
      if (posted.current) {
        finished.current = true;
        setLocked(true);
        setMessage(
          "Submitted operation unknown. Do not repeat it; stopping a wait is not rollback.",
        );
      } else {
        finished.current = true;
        setLocked(true);
        setMessage(
          "Protected intake unavailable. No inquiry or confirmation POST was dispatched by this form.",
        );
      }
    } finally {
      clearTimeout(timeout);
      if (widget.current) {
        try {
          widget.current.api.remove(widget.current.id);
        } catch {
          /* Cleanup only. */
        }
        widget.current = null;
      }
      if (current === generation.current) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  if (access.state !== "ready")
    return (
      <div className="inquiry-paused-card" role="status">
        <p className="eyebrow">Direct inquiries</p>
        <h3>Online form paused</h3>
        <p>
          Direct inquiry intake is awaiting final privacy and verification setup. Use the contact
          links below or check back soon to send a message without an account.
        </p>
      </div>
    );
  return (
    <form
      ref={form}
      onSubmit={submit}
      className="inquiry-request-form"
      aria-busy={busy}
      aria-label={
        confirmation
          ? "Confirm reply address"
          : requestKind === "question"
            ? "Account-free inquiry"
            : `${requestKind} request`
      }
    >
      <p>
        Used only to handle this request and reply. No membership or marketing opt-in is required.{" "}
        <a href="/privacy">Read privacy information</a>. Do not include passwords, identity
        documents or children’s sensitive details. Drafts and reviews clear on hiding or after five
        minutes; nothing is saved automatically.
      </p>
      {!confirmation && (
        <fieldset disabled={busy || locked || review !== null}>
          <legend>Your request</legend>
          <label>
            Your reply email
            <input name="email" type="email" required maxLength={254} autoComplete="email" />
          </label>
          <label>
            Name (optional)
            <input name="name" maxLength={100} autoComplete="name" />
          </label>
          {requestKind === "question" ? (
            <>
              <label>
                Inquiry about
                <select name="interest">
                  <option value="general">General question</option>
                  <option value="studio">Studio</option>
                  <option value="academy">Academy</option>
                </select>
              </label>
              <label>
                Message
                <textarea name="message" required maxLength={4000} />
              </label>
            </>
          ) : requestKind === "project" ? (
            <>
              <label>
                Project area
                <select name="area">
                  <option value="electronics">Electronics / PCB</option>
                  <option value="firmware">Firmware</option>
                  <option value="connected systems">Connected systems</option>
                  <option value="automation">Automation</option>
                  <option value="other">Other</option>
                </select>
              </label>
              <label>
                What would you like to build or solve?
                <textarea name="goal" required maxLength={1600} />
              </label>
              <label>
                Technical constraints or hardware already available (optional)
                <textarea name="constraints" maxLength={800} />
              </label>
              <label>
                Budget preference, including currency (optional)
                <input name="budget" maxLength={120} autoComplete="off" />
              </label>
              <label>
                Timeline preference (optional)
                <input name="timeline" maxLength={160} autoComplete="off" />
              </label>
              <p>
                No price, technical feasibility or delivery date is agreed by submitting a brief.
                File uploads and automatic link fetching are not provided.
              </p>
            </>
          ) : (
            <>
              {requestKind === "academy" && selectedPlan && (
                <section aria-label="Optional published plan discussion">
                  <h3>Plan to discuss: {selectedPlan.name}</h3>
                  <p>
                    Published version {selectedPlan.version} ·{" "}
                    {formatPlanAmount(selectedPlan.amountMinor)} per month · Kits excluded ·
                    Customer terms {selectedPlan.termsVersion}
                  </p>
                  <p>
                    This page resolved the viewed version against the current public feed.
                    Publication can change before staff review; this is not an offer acceptance or
                    price agreement.
                  </p>
                  <label>
                    <input name="includePlan" type="checkbox" /> Include this displayed plan
                    reference in my reviewed request — not purchase, terms acceptance or enrollment.
                  </label>
                </section>
              )}
              <label>
                {requestKind === "academy"
                  ? "Learning topic or session you want to discuss"
                  : "What would you like to see or discuss?"}
                <input name="topic" required maxLength={200} />
              </label>
              <label>
                Preferred date (optional, not an available slot)
                <input name="preferredDate" type="date" min="2000-01-01" max="2199-12-31" />
              </label>
              <label>
                Preferred time or time window (optional)
                <input name="preferredTime" maxLength={120} autoComplete="off" />
              </label>
              <label>
                Timezone for that time (required if a time is supplied)
                <input name="timezone" maxLength={80} autoComplete="off" />
              </label>
              <label>
                Proposed group size (not approved capacity)
                <input
                  name="participants"
                  type="number"
                  min={1}
                  max={100}
                  defaultValue={1}
                  required
                />
              </label>
              <label>
                Additional practical notes (optional)
                <textarea name="notes" maxLength={1200} />
              </label>
              <p>
                {requestKind === "academy"
                  ? "A request does not enroll anyone or confirm suitability, kits, fees or a place. Guardian and safeguarding arrangements must be agreed separately; do not enter children’s personal details."
                  : "An accompanied visit needs a separately confirmed host, location and safety arrangements. Do not travel until confirmed; this request grants no workshop access."}
              </p>
            </>
          )}
        </fieldset>
      )}
      {review && (
        <section aria-label="Review exact request" className="inquiry-request-review">
          <h3>Review before sending</h3>
          <p>Reply email: {review.email}</p>
          {review.name && <p>Name: {review.name}</p>}
          <p className="inquiry-request-text">{review.message}</p>
          <p>This is a request only. No slot, payment, project or enrollment is confirmed.</p>
          <button
            type="button"
            className="button button-outline button-small"
            disabled={busy || locked}
            onClick={() => {
              reviewed.current = null;
              setReview(null);
              setMessage("Editing request. Nothing has been submitted.");
            }}
          >
            Edit request
          </button>
        </section>
      )}
      <label className="inquiry-honeypot" aria-hidden="true">
        Leave this empty
        <input name="website" tabIndex={-1} autoComplete="off" />
      </label>
      <div className="captcha-card" aria-label="Security verification">
        <div className="captcha-card-head">
          <svg
            className="captcha-shield"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            <path d="m9 12 2 2 4-4" />
          </svg>
          <div>
            <strong>Security check</strong>
            <span>Runs automatically when you submit to prevent automated abuse.</span>
          </div>
        </div>
        <div id={id} className="captcha-mount" />
      </div>
      <div className="inquiry-actions">
        <button
          type="submit"
          className="button button-primary"
          disabled={busy || locked || (confirmation && !staged)}
        >
          {busy
            ? confirmation
              ? "Confirming…"
              : "Preparing & sending…"
            : confirmation
              ? "Confirm reply address explicitly"
              : requiresReview
                ? review
                  ? "Send reviewed request"
                  : "Review request — not send"
                : "Send inquiry without an account"}
        </button>
      </div>
      <p className="inline-status" role="status" aria-live="polite">
        {message}
      </p>
    </form>
  );
}
