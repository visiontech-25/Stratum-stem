"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  accountContinuationMessages,
  createAccountContinuationController,
  type AccountContinuationView,
} from "@/lib/account-continuation-controller";

export function AccountContinuation({ enabled }: { enabled: boolean }) {
  const [view, setView] = useState<AccountContinuationView>("ready");
  const [visible, setVisible] = useState(false);
  const [controller] = useState(() => createAccountContinuationController(enabled, setView));
  const statusId = `continuation-${useId().replace(/[^A-Za-z0-9_-]/g, "_")}`;
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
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
    };
  }, [controller]);
  useEffect(() => {
    if (
      visible &&
      document.visibilityState === "visible" &&
      view !== "ready" &&
      view !== "working" &&
      view !== "cleared"
    )
      status.current?.focus();
  }, [view, visible]);

  if (!controller.available)
    return (
      <p className="auth-status" role="status">
        Authentication is not enabled. This preview cannot exchange a confirmation or sign-in code.
        Do not enter real credentials.
      </p>
    );
  const ready = view === "ready" || view === "prepare_failed";
  return (
    <div className="sign-in-unavailable" aria-busy={view === "working"}>
      <p
        ref={status}
        id={statusId}
        className="auth-status"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        tabIndex={-1}
      >
        {accountContinuationMessages[view]}
      </p>
      <button
        className="button button-primary"
        type="button"
        disabled={!visible || !ready}
        aria-describedby={statusId}
        onClick={() => {
          if (document.visibilityState !== "visible" || !controller.canStart()) return;
          void controller.start();
        }}
      >
        {view === "working" ? "Checking continuation…" : "Continue sign-in"}
      </button>
      {visible && view === "verified" && (
        <a
          className="text-link"
          href="/account"
          onClick={(event) => {
            if (document.visibilityState !== "visible" || !controller.canFollowAccount())
              event.preventDefault();
          }}
        >
          View account setup status
        </a>
      )}
      <p className="notice-footnote">
        The protected handoff expires after two minutes. Identity verification does not confer staff
        access, accept terms, verify historical inquiry ownership or enroll anyone.
      </p>
    </div>
  );
}
