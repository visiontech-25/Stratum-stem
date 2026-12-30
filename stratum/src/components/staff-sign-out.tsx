"use client";

import { useState } from "react";
import { useStaffDisplayLifecycle } from "./staff-display-lifecycle";
import { navigateStaff, staffNavigationFailureMessage, useStaffRequest } from "./staff-request";

/** Ends only this staff sign-in on explicit request. Before admission the server
 * refuses cancellation if a workspace exists. Never fall back between the two paths.
 */
export function StaffSignOut({ beforeAdmission = false }: { beforeAdmission?: boolean }) {
  const request = useStaffRequest();
  const { panel, begin, owns } = useStaffDisplayLifecycle(request);
  const [started, setStarted] = useState(false);
  async function signOut() {
    const current = begin();
    if (current === null) return;
    setStarted(true);
    const result = beforeAdmission
      ? await request.submit("cancel", {})
      : await request.submit("logout", { kind: "logout" });
    if (!result || !owns(current)) return;
    if (!result.providerAcknowledged) {
      request.setMessage(
        "Workspace access ended, but sign-out is incomplete. Finish signing out on the verification page.",
      );
    } else if (!navigateStaff(result.next)) request.setMessage(staffNavigationFailureMessage);
  }
  return (
    <div ref={panel} className="staff-form" aria-busy={request.busy}>
      <button
        className="button button-outline"
        type="button"
        onClick={() => void signOut()}
        disabled={!request.ready || request.busy}
      >
        {request.busy
          ? "Signing out…"
          : beforeAdmission
            ? "Sign out and start again"
            : "Sign out of admin"}
      </button>
      <p role="status" className="small-note">
        {request.busy
          ? "Signing out…"
          : started || !request.ready
            ? request.message
            : "Only this admin sign-in will end. Your customer account and other devices won’t be signed out."}
      </p>
      {started && !request.busy && !request.ready && (
        <a className="text-link" href={beforeAdmission ? "/settings" : "/mfa"}>
          {beforeAdmission ? "Check admin settings" : "Check sign-in or finish signing out"}
        </a>
      )}
    </div>
  );
}
