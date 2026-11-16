"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { AccountLogoutControl } from "./account-logout-control";
import {
  createAccountSessionController,
  type AccountSessionView,
} from "@/lib/account-session-controller";
import type { AccountPresentationBoundary } from "@/lib/account-presentation-boundary";
import { createBrowserPresentation } from "@/lib/browser-presentation";

const messages = {
  ready: "No identity has been checked. You may explicitly check the current account session.",
  working:
    "Checking live identity and shared server-side session denial. No customer records are requested.",
  prepare_failed:
    "The check could not be prepared. No session-check POST was attempted. You may explicitly try again.",
  session_checked:
    "The server reported a live identity and no shared denial at the time of this check. This is not continuing authorization.",
  denied:
    "The check was not accepted. A signed-in identity or usable session is not confirmed; sign-out is not implied.",
  unavailable:
    "The check is unavailable. Identity and server-side session policy could not be confirmed.",
  unknown:
    "The check outcome is unknown. Cancelling or losing a reply does not sign out or revoke the session. No request is automatically repeated.",
  expired:
    "The displayed identity token has expired. No usable session is confirmed. You may explicitly check again.",
  cleared:
    "The previous result has been cleared. No current identity is confirmed; check again explicitly if needed.",
  signing_out:
    "The session result was cleared for a reserved sign-out, revoke-all or credential operation. Consult that operation's receipt; this page will not recheck or repeat a security operation.",
} satisfies Record<AccountSessionView["state"], string>;

/** Mounting never starts a request. Hide/leave/sign-out clears snapshots and cancels owned work. */
export function AccountSessionPanel({
  enabled,
  boundary,
}: {
  enabled: boolean;
  boundary: AccountPresentationBoundary;
}) {
  const [view, setView] = useState<AccountSessionView>({ state: "ready" });
  const [visible, setVisible] = useState(false);
  const snapshotRegion = useRef<HTMLDListElement>(null);
  const clearSnapshot = useCallback(() => {
    if (snapshotRegion.current) snapshotRegion.current.hidden = true;
  }, []);
  const [presentation] = useState(createBrowserPresentation);
  const [controller] = useState(() =>
    createAccountSessionController(enabled, setView, undefined, presentation.clear),
  );
  const baseId = `account-session-${useId().replace(/[^A-Za-z0-9_-]/g, "_")}`;
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const detachPresentation = presentation.bind(clearSnapshot);
    controller.activate();
    const unsubscribe = boundary.subscribe(() => controller.beginSignOut());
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
      detachPresentation();
    };
  }, [controller, boundary, presentation, clearSnapshot]);
  useEffect(() => {
    if (
      visible &&
      document.visibilityState === "visible" &&
      !["ready", "working", "cleared", "signing_out", "expired"].includes(view.state)
    )
      status.current?.focus();
  }, [view, visible]);
  return (
    <>
      <section
        className="sign-in-unavailable"
        aria-labelledby={`${baseId}-title`}
        aria-busy={view.state === "working"}
      >
        <h3 id={`${baseId}-title`}>Explicit identity-session check</h3>
        {!controller.available ? (
          <p className="auth-status" role="status">
            Session checks are unavailable until runtime prerequisites are reviewed. Opening this
            page makes no identity request.
          </p>
        ) : (
          <>
            <p
              ref={status}
              id={`${baseId}-status`}
              className="auth-status"
              role="status"
              aria-live="polite"
              aria-atomic="true"
              tabIndex={-1}
            >
              {messages[view.state]}
            </p>
            {view.state === "session_checked" && visible && !boundary.isLocked() && (
              <dl ref={snapshotRegion}>
                <dt>Identity assurance</dt>
                <dd>
                  {view.assurance === "aal2"
                    ? "AAL2 — not staff admission"
                    : "AAL1 — not staff admission"}
                </dd>
                <dt>Checked token expiry (UTC)</dt>
                <dd>
                  <time dateTime={new Date(view.expiresAt).toISOString()}>
                    {new Date(view.expiresAt).toISOString()}
                  </time>
                </dd>
              </dl>
            )}
            <button
              className="button button-outline"
              type="button"
              disabled={
                !visible ||
                boundary.isLocked() ||
                view.state === "working" ||
                view.state === "signing_out"
              }
              aria-describedby={`${baseId}-status`}
              onClick={() => {
                if (
                  document.visibilityState !== "visible" ||
                  boundary.isLocked() ||
                  !controller.canStart()
                )
                  return;
                void controller.start();
              }}
            >
              {view.state === "working"
                ? "Checking account session…"
                : "Check current account session"}
            </button>
          </>
        )}
        <p className="notice-footnote">
          Only assurance and expiry are displayed. No email, token, identifier, customer record or
          membership is returned. Every future protected request must independently verify its
          current authority.
        </p>
      </section>
      <section className="sign-in-unavailable" aria-labelledby={`${baseId}-logout-title`}>
        <h3 id={`${baseId}-logout-title`}>Explicit account-session sign-out</h3>
        <AccountLogoutControl enabled={enabled} boundary={boundary} />
      </section>
    </>
  );
}
