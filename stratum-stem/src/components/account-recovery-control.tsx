"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  createAccountRecoveryController,
  type AccountRecoveryView,
} from "@/lib/account-recovery-controller";
import { createSynchronousCleanup } from "@/lib/synchronous-cleanup";

/** Describes evidence without upgrading provider acknowledgment to password or session settlement. */
function recoveryMessage(view: AccountRecoveryView): string {
  if (view.state === "reply") {
    const reply = view.reply;
    if (reply.state === "recovery_unknown")
      return "Recovery exchange is unknown. No password dispatch was attempted by this request. A session may have been produced; cleanup is not confirmed. Do not repeat this recovery.";
    if (reply.state === "unknown")
      return "Credential claim acknowledgment is unknown. No password provider dispatch was attempted. Durable denial may have committed. Do not repeat this operation.";
    if (reply.state === "denied")
      return "Recovery was not accepted. No password change or session cleanup is confirmed. This control will not repeat it.";
    return `Durable SQL session denial committed. Password dispatch: ${reply.dispatch}. Evidence receipt: ${reply.receipt}. Shared fence: ${reply.sharedFence}. Provider cleanup: ${reply.cleanup}. Recovered login cookies were not published. These acknowledgments are not independently verified password settlement or browser sign-out.`;
  }
  return {
    ready:
      "Enter a new customer password for one explicit completion. Opening this page does not exchange the protected email handoff.",
    working: "One recovery completion is in progress. Do not submit another request.",
    invalid:
      "Use a password of 12–128 characters and matching confirmation. No recovery POST was attempted.",
    interrupted:
      "This recovery control was interrupted and remains closed. Returning does not restore a handoff or retry work.",
    expired:
      "This document's recovery window expired. It cannot extend the protected server handoff.",
    prepare_failed:
      "Preparation was not confirmed. No recovery completion POST was attempted by this browser request. This control remains closed.",
    unknown:
      "The outcome is unknown. Cancellation cannot undo an exchange, session denial or provider password mutation. Do not repeat the request.",
  }[view.state];
}

/** One retained, explicit customer recovery form. No browser SDK, tokens or mount-time Auth work.
 * @param enabled Reviewed public-only presentation decision; server authorization remains independent.
 */
export function AccountRecoveryControl({ enabled }: { enabled: boolean }) {
  const [view, setView] = useState<AccountRecoveryView>({ state: "ready" });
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
    createAccountRecoveryController(enabled, setView, cleanup.clear),
  );
  const id = `recovery-${useId().replace(/[^A-Za-z0-9_-]/g, "_")}`;
  useEffect(() => {
    const unbind = cleanup.bind(clear);
    controller.activate();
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
      controller.deactivate();
      unbind();
    };
  }, [controller, cleanup, clear]);
  useEffect(() => {
    if (
      visible &&
      document.visibilityState === "visible" &&
      !["ready", "working"].includes(view.state)
    )
      status.current?.focus();
  }, [view, visible]);
  return (
    <div className="sign-in-unavailable" aria-busy={view.state === "working"}>
      {!controller.available ? (
        <p className="auth-status" role="status">
          Recovery is unavailable until its separate provider, SQL, revocation and document-security
          prerequisites are reviewed. Do not enter real credentials in this preview.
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
            {recoveryMessage(view)}
          </p>
          <form
            ref={form}
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault();
              if (document.visibilityState !== "visible" || !controller.canStart()) {
                clear();
                return;
              }
              const values = new FormData(event.currentTarget);
              const password = String(values.get("password") ?? ""),
                confirmation = String(values.get("confirmation") ?? "");
              clear();
              void controller.start(
                password === confirmation ? { requestId: crypto.randomUUID(), password } : null,
              );
            }}
          >
            <fieldset
              disabled={!visible || !controller.canStart()}
              aria-describedby={`${id}-status`}
            >
              <legend>Complete customer password recovery once</legend>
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
              <label htmlFor={`${id}-confirmation`}>Confirm new password</label>
              <input
                id={`${id}-confirmation`}
                name="confirmation"
                type="password"
                required
                minLength={12}
                maxLength={128}
                autoComplete="new-password"
              />
              <button className="button button-primary" type="submit">
                Submit recovery completion once
              </button>
            </fieldset>
          </form>
        </>
      )}
      <p className="notice-footnote">
        The staged handoff lasts at most two minutes within the original ten-minute recovery action.
        Recovery preserves the Auth UUID; it does not bypass staff, owner or MFA protections, accept
        terms or grant customer membership. Password fields clear before asynchronous work and on
        hide/leave; memory erasure is not guaranteed.
      </p>
    </div>
  );
}
