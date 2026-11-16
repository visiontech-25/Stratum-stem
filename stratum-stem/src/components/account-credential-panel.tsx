"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { AccountPresentationBoundary } from "@/lib/account-presentation-boundary";
import { createSynchronousCleanup } from "@/lib/synchronous-cleanup";
import {
  createAccountCredentialController,
  type AccountCredentialView,
} from "@/lib/account-credential-controller";

function message(view: AccountCredentialView): string {
  if (view.state === "reply") {
    const reply = view.reply;
    if (reply.state === "denied")
      return "The request was not accepted. No credential change is confirmed. This workspace will not repeat it.";
    if (reply.state === "unknown")
      return "SQL claim acknowledgment is unknown. No provider credential call was attempted by this request. Session denial may have committed; do not repeat this operation.";
    if (reply.operation === "reauthenticate")
      return reply.dispatch === "provider_acknowledged" &&
        reply.receipt === "recorded" &&
        reply.continuation !== null
        ? "The provider acknowledged reauthentication and SQL recorded the evidence. A short-lived action continuation is available for this exact session. Delivery is not confirmed. If you receive the provider nonce, enter it below for one explicit password request."
        : reply.dispatch === "provider_acknowledged" && reply.receipt === "recorded"
          ? "The provider acknowledged reauthentication and SQL recorded the evidence, but its password-action continuation is unavailable, expired or withdrawn. Password submission stays closed; no automatic resend occurs."
          : "Reauthentication or its evidence receipt is not confirmed. No automatic resend or password request will occur.";
    return `SQL session denial committed. Credential dispatch: ${reply.dispatch === "provider_acknowledged" ? "provider acknowledged" : reply.dispatch === "not_dispatched" ? "not dispatched" : "attempted, outcome unknown"}. Evidence receipt: ${reply.receipt}. Shared fence: ${reply.sharedFence}. Provider session cleanup: ${reply.cleanup}. Auth-cookie publication was suppressed; browser cookie removal and password settlement are not independently verified.`;
  }
  const messages = {
    ready:
      "No credential request has been made. Begin with explicit reauthentication; opening this page does not check identity.",
    working:
      "A single credential request is in progress. No request will be automatically repeated.",
    blocked: "Another security operation reserved this workspace. Credential requests are blocked.",
    interrupted:
      "The credential workflow was interrupted and stays closed. Returning does not restore secrets or repeat requests.",
    unknown:
      "The outcome is unknown. Cancelling or losing a reply does not undo session denial or a provider mutation. Do not retry.",
    invalid:
      "Use a 12–128 character password, a 6–128 character alphanumeric nonce and, if required, a current password of at most 128 characters.",
    prepare_failed:
      "Preparation was not confirmed; no credential POST was attempted by this browser request. The workspace reservation remains closed.",
  };
  return messages[view.state];
}
/** Explicit customer-only reauthentication/password addition or change. No browser Auth SDK/token.
 * Uncontrolled secret inputs are synchronously cleared before awaits, on reservation and hide/leave.
 */
export function AccountCredentialPanel({
  enabled,
  boundary,
}: {
  enabled: boolean;
  boundary: AccountPresentationBoundary;
}) {
  const [view, setView] = useState<AccountCredentialView>({ state: "ready" });
  const [visible, setVisible] = useState(false);
  const form = useRef<HTMLFormElement>(null),
    status = useRef<HTMLParagraphElement>(null);
  const clear = useCallback(() => {
    form.current?.reset();
    if (form.current)
      for (const input of form.current.querySelectorAll<HTMLInputElement>("input"))
        input.value = "";
  }, []);
  const [cleanup] = useState(createSynchronousCleanup);
  const [controller] = useState(() =>
    createAccountCredentialController(enabled, boundary, setView, cleanup.clear),
  );
  const id = `account-credentials-${useId().replace(/[^A-Za-z0-9_-]/g, "_")}`;
  useEffect(() => {
    const unbind = cleanup.bind(clear);
    controller.activate();
    const unsubscribe = boundary.subscribe(() => controller.reserved());
    const hide = () => {
      setVisible(false);
      controller.suspend();
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") hide();
      else {
        controller.resume();
        setVisible(true);
      }
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", visibility);
    visibility();
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", visibility);
      unsubscribe();
      controller.deactivate();
      unbind();
    };
  }, [controller, boundary, cleanup, clear]);
  useEffect(() => {
    if (
      visible &&
      document.visibilityState === "visible" &&
      !["ready", "working"].includes(view.state)
    )
      status.current?.focus();
  }, [view, visible]);
  return (
    <section
      className="sign-in-unavailable"
      aria-labelledby={`${id}-title`}
      aria-busy={view.state === "working"}
    >
      <h3 id={`${id}-title`}>Customer password addition or change</h3>
      <p>
        This surface excludes staff, the permanent owner and factor-bearing accounts. It does not
        recover a lost login, remove MFA, link Google identities or grant membership. Provider
        password/nonce policy requires separate review.
      </p>
      {!controller.available ? (
        <p className="auth-status" role="status">
          Credential operations are unavailable until their separate backend, SQL, provider and
          revocation prerequisites are reviewed.
        </p>
      ) : (
        <>
          <p
            ref={status}
            id={`${id}-status`}
            className="auth-status"
            role="status"
            aria-live="polite"
            aria-atomic="true"
            tabIndex={-1}
          >
            {message(view)}
          </p>
          <button
            className="button button-outline"
            type="button"
            disabled={!visible || !controller.canStart("reauthenticate")}
            aria-describedby={`${id}-status`}
            onClick={() => {
              if (document.visibilityState !== "visible" || !controller.canStart("reauthenticate"))
                return;
              void controller.start({ kind: "reauthenticate", requestId: crypto.randomUUID() });
            }}
          >
            Request reauthentication nonce
          </button>
          <form
            ref={form}
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault();
              if (document.visibilityState !== "visible" || !controller.canStart("password")) {
                clear();
                return;
              }
              const values = new FormData(event.currentTarget);
              const password = String(values.get("password") ?? ""),
                nonce = String(values.get("nonce") ?? ""),
                currentPassword = String(values.get("currentPassword") ?? "");
              clear();
              void controller.start({
                kind: "password",
                requestId: crypto.randomUUID(),
                password,
                nonce,
                ...(currentPassword ? { currentPassword } : {}),
              });
            }}
          >
            <fieldset disabled={!visible || !controller.canStart("password")}>
              <legend>One explicit password request</legend>
              <label htmlFor={`${id}-password`}>New password</label>
              <input
                id={`${id}-password`}
                name="password"
                type="password"
                required
                minLength={12}
                maxLength={128}
                autoComplete="new-password"
              />
              <label htmlFor={`${id}-nonce`}>Received reauthentication nonce</label>
              <input
                id={`${id}-nonce`}
                name="nonce"
                type="password"
                required
                minLength={6}
                maxLength={128}
                pattern="[A-Za-z0-9]{6,128}"
                autoComplete="off"
              />
              <label htmlFor={`${id}-current`}>Current password, if the provider requires it</label>
              <input
                id={`${id}-current`}
                name="currentPassword"
                type="password"
                maxLength={128}
                autoComplete="current-password"
              />
              <button
                className="button button-outline"
                type="submit"
                aria-describedby={`${id}-status`}
              >
                Submit password request once
              </button>
            </fieldset>
          </form>
        </>
      )}
      <p className="notice-footnote">
        Password requests first commit denial of existing customer sessions. Failure or cancellation
        does not undo that denial. Unrecorded or uncertain attempts need operator-reviewed
        reconciliation, not another password attempt. Clearing fields is not guaranteed memory
        erasure; Auth-cookie suppression does not prove browser sign-out.
      </p>
    </section>
  );
}
