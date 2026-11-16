"use client";

import Link from "next/link";
import type { FormEvent } from "react";
import { navigateStaff, staffNavigationFailureMessage, useStaffRequest } from "./staff-request";
import { useStaffDisplayLifecycle } from "./staff-display-lifecycle";

/** The selector distinguishes a stale page; credentials remain in server-only cookies. */
export function StaffOAuthCompletion({ selector }: { selector: string }) {
  const request = useStaffRequest();
  const { panel, cleared, begin, owns } = useStaffDisplayLifecycle(request);

  async function complete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const current = begin();
    if (current === null) return;
    const result = await request.submit("complete", { selector });
    if (result && owns(current) && !navigateStaff(result.next))
      request.setMessage(staffNavigationFailureMessage);
  }

  return (
    <div ref={panel} className="staff-form" aria-busy={request.busy}>
      <p id="completion-status" className="auth-status" role="status" aria-live="polite">
        {request.message}
      </p>
      {cleared && (
        <p className="small-note">
          Returning to this screen does not repeat completion or confirm sign-in. An interrupted
          submission remains disabled with its outcome unknown.
        </p>
      )}
      <form action="/auth/complete" method="post" onSubmit={complete}>
        <fieldset
          disabled={!request.ready || request.busy}
          aria-describedby="completion-status completion-policy"
        >
          <legend className="sr-only">Explicitly complete Google sign-in</legend>
          <button className="button button-primary" type="submit">
            Complete sign-in and continue to MFA
          </button>
        </fieldset>
      </form>
      <p id="completion-policy" className="small-note">
        This short-lived continuation is checked again on submission. After an attempted completion,
        do not resubmit, even after a timeout or rejected reply: the provider or consume-once claim
        may already have changed. No automatic retry is performed.
      </p>
      <noscript>
        <p>
          JavaScript is required to prepare the signed protected form. This page does not exchange a
          code on its own.
        </p>
      </noscript>
      <p className="small-note">
        Check sign-in continuation using{" "}
        <Link className="text-link" href="/mfa">
          MFA admission
        </Link>
        .{" "}
        <Link className="text-link" href="/login">
          Team sign-in
        </Link>{" "}
        does not silently replace an existing identity. Internal navigation is shown only after
        private admission.
      </p>
    </div>
  );
}
