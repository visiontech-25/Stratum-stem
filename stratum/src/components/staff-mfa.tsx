"use client";

import Link from "next/link";
import { useCallback, useState, type FormEvent } from "react";
import type { StaffFactorProjection } from "@/lib/staff-factor-contract";
import { StaffFactorSelect } from "./staff-factor-select";
import { navigateStaff, staffNavigationFailureMessage, useStaffRequest } from "./staff-request";
import { useStaffDisplayLifecycle } from "./staff-display-lifecycle";

export function StaffMfa() {
  const request = useStaffRequest();
  const [factors, setFactors] = useState<StaffFactorProjection["factors"] | null>(null);
  const clearRecords = useCallback(() => {
    setFactors(null);
  }, []);
  const { panel, cleared, begin, owns } = useStaffDisplayLifecycle(request, clearRecords);
  async function loadFactors() {
    const current = begin();
    if (current === null) return;
    setFactors(null);
    const result = await request.submit("factors", {});
    if (result && owns(current)) {
      setFactors(result.factors);
      if (result.factors.length === 0)
        request.setMessage(
          "No verified TOTP authenticator is available. Enrollment and recovery are not enabled; private access cannot be admitted.",
        );
    }
  }
  async function admit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const code = data.get("code");
    const factorId = data.get("factor_id");
    if (typeof code !== "string" || typeof factorId !== "string" || !factorId) return;
    const current = begin();
    if (current === null) {
      form.reset();
      return;
    }
    setFactors(null);
    const result = await request.submit("admit", { code, factor_id: factorId });
    if (result && owns(current) && !navigateStaff(result.next))
      request.setMessage(staffNavigationFailureMessage);
  }
  async function cancel() {
    const current = begin();
    if (current === null) return;
    setFactors(null);
    const result = await request.submit("cancel", {});
    if (result && owns(current) && !navigateStaff(result.next))
      request.setMessage(staffNavigationFailureMessage);
  }
  return (
    <div ref={panel} className="staff-form" aria-busy={request.busy}>
      <p id="mfa-status" className="auth-status" role="status" aria-live="polite">
        {request.message}
      </p>
      {cleared && (
        <p className="small-note" role="status">
          Earlier factor choices and entered codes have been cleared. Returning here does not load
          factors, retry admission or sign out. Use an explicit load only if this form remains
          available.
        </p>
      )}
      <button
        className="button button-outline"
        type="button"
        onClick={() => void loadFactors()}
        disabled={!request.ready || request.busy}
        aria-describedby="mfa-status mfa-policy"
      >
        Load / refresh enrolled authenticators
      </button>
      <form action="/auth/admit" method="post" onSubmit={admit}>
        <fieldset
          disabled={!request.ready || request.busy || !factors?.length}
          aria-describedby="mfa-status mfa-policy"
        >
          <legend className="sr-only">Verify your enrolled authenticator</legend>
          <StaffFactorSelect id="admission-factor" factors={factors ?? []} />
          <label htmlFor="admission-code">Six-digit authenticator code</label>
          <input
            id="admission-code"
            name="code"
            type="text"
            inputMode="numeric"
            pattern="[0-9]{6}"
            minLength={6}
            maxLength={6}
            autoComplete="one-time-code"
            required
          />
          <button className="button button-primary" type="submit">
            Verify and request private access
          </button>
        </fieldset>
      </form>
      <p id="mfa-policy" className="small-note">
        Load and select an already verified TOTP factor. The server rechecks your own current factor
        before issuing a challenge; selection alone grants nothing. Membership and policy are
        checked separately by the protected operation. Enrollment and recovery are not available.
      </p>
      <button
        className="button button-outline"
        type="button"
        onClick={() => void cancel()}
        disabled={!request.ready || request.busy}
        aria-describedby="mfa-status"
      >
        Sign out before private admission
      </button>
      <p className="small-note">
        Pre-admission sign-out revokes the current Auth session through the supported provider API.
        An existing private session requires durable private logout after current admission is
        confirmed; this screen cannot bypass revocation or replace a stale private handle.
      </p>
      <noscript>
        <p>
          JavaScript is required for protected MFA and sign-out requests. No operation is enabled
          without it.
        </p>
      </noscript>
      <Link className="text-link" href="/login">
        Back to sign-in
      </Link>
    </div>
  );
}
