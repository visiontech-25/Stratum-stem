"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  accountLogoutMessages,
  createAccountLogoutController,
  type AccountLogoutView,
} from "@/lib/account-logout-controller";
import {
  createAccountPresentationBoundary,
  type AccountPresentationBoundary,
} from "@/lib/account-presentation-boundary";

/** Standalone Settings action. Only an explicit click starts a current-session sign-out. */
export function AccountSettingsLogout({ enabled }: { enabled: boolean }) {
  const [boundary] = useState(createAccountPresentationBoundary);
  return <AccountLogoutControl enabled={enabled} boundary={boundary} />;
}

/** No mount-time preparation, session lookup, automatic navigation or retry. */
export function AccountLogoutControl({
  enabled,
  boundary,
}: {
  enabled: boolean;
  boundary: AccountPresentationBoundary;
}) {
  const [view, setView] = useState<AccountLogoutView>("ready");
  const [reserved, setReserved] = useState(false);
  const [visible, setVisible] = useState(false);
  const [controller] = useState(() => createAccountLogoutController(enabled, setView));
  const statusId = `logout-${useId().replace(/[^A-Za-z0-9_-]/g, "_")}`;
  const status = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    controller.activate();
    const unsubscribe = boundary.subscribe(() => setReserved(true));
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
    };
  }, [controller, boundary]);
  useEffect(() => {
    if (visible && document.visibilityState === "visible" && view !== "ready" && view !== "working")
      status.current?.focus();
  }, [view, visible]);
  if (!controller.available)
    return (
      <p className="auth-status" role="status">
        Account sign-out is not enabled in this unconfigured preview. No session lookup or logout
        request is available.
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
        {reserved && ready
          ? "A security operation has been reserved. This page will not dispatch another sign-out or revoke-all request; use the operation's result below."
          : accountLogoutMessages[view]}
      </p>
      <button
        className="button button-outline"
        type="button"
        disabled={!visible || !ready || reserved}
        aria-describedby={statusId}
        onClick={() => {
          if (
            document.visibilityState !== "visible" ||
            !controller.canStart() ||
            !boundary.reserve("sign_out")
          )
            return;
          void controller.start();
        }}
      >
        {view === "working" ? "Signing out…" : "Sign out of customer account"}
      </button>
    </div>
  );
}
