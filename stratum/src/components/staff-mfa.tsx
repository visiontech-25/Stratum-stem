"use client";

import { useCallback, useState, type FormEvent } from "react";
import type { StaffFactorProjection } from "@/lib/staff-factor-contract";
import { StaffFactorSelect } from "./staff-factor-select";
import { navigateStaff, staffNavigationFailureMessage, useStaffRequest } from "./staff-request";
import { useStaffDisplayLifecycle } from "./staff-display-lifecycle";
import { DocumentLink } from "./document-link";
import { StaffSignOut } from "./staff-sign-out";

/** Loads only on request and clears the code before verification. A failed attempt
 * can lead to an independent, explicit sign-out, never a second code submission.
 */
export function StaffMfa() {
  const request = useStaffRequest();
  const [operation, setOperation] = useState<"factors" | "admit" | "cancel" | "done" | null>(null);
  const [factors, setFactors] = useState<StaffFactorProjection["factors"] | null>(null);
  const clearRecords = useCallback(() => setFactors(null), []);
  const { panel, cleared, begin, owns } = useStaffDisplayLifecycle(request, clearRecords);
  async function loadFactors() {
    const current = begin();
    if (current === null) return;
    setOperation("factors");
    setFactors(null);
    const result = await request.submit("factors", {});
    if (result && owns(current)) {
      setFactors(result.factors);
      if (result.factors.length === 0)
        request.setMessage("No verified authenticator found. Open Help below for setup options.");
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
    setOperation("admit");
    setFactors(null);
    const result = await request.submit("admit", { code, factor_id: factorId });
    if (result && owns(current)) setOperation("done");
    if (result && owns(current) && !navigateStaff(result.next))
      request.setMessage(staffNavigationFailureMessage);
  }
  async function cancel() {
    const current = begin();
    if (current === null) return;
    setOperation("cancel");
    setFactors(null);
    const result = await request.submit("cancel", {});
    if (result && owns(current) && !navigateStaff(result.next))
      request.setMessage(staffNavigationFailureMessage);
  }
  const settled = operation !== null && !request.ready && !request.busy;
  const progress =
    operation === "admit"
      ? "Checking your code…"
      : operation === "cancel"
        ? "Signing out…"
        : "Finding your authenticators…";
  return (
    <div ref={panel} className="staff-form" aria-busy={request.busy}>
      <p id="mfa-status" className="auth-status" role="status" aria-live="polite">
        {request.busy
          ? progress
          : request.ready && cleared
            ? "Open your authenticator app to get a six-digit code."
            : request.message}
      </p>
      {settled ? (
        <>
          <DocumentLink className="text-link" href="/">
            Check my workspace
          </DocumentLink>
          {(operation === "admit" || operation === "factors") && <StaffSignOut beforeAdmission />}
        </>
      ) : (
        <>
          <button
            className="button button-outline"
            type="button"
            onClick={() => void loadFactors()}
            disabled={!request.ready || request.busy}
            aria-describedby="mfa-status"
          >
            {factors ? "Refresh authenticators" : "Find my authenticator"}
          </button>
          {Boolean(factors?.length) && (
            <form action="/auth/admit" method="post" onSubmit={admit}>
              <fieldset
                disabled={!request.ready || request.busy || !factors?.length}
                aria-describedby="mfa-status"
              >
                <legend className="sr-only">Verify your authenticator</legend>
                <StaffFactorSelect id="admission-factor" factors={factors ?? []} />
                <label htmlFor="admission-code">Six-digit code</label>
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
                  Verify and continue
                </button>
              </fieldset>
            </form>
          )}
          <button
            className="button button-outline"
            type="button"
            onClick={() => void cancel()}
            disabled={!request.ready || request.busy}
            aria-describedby="mfa-status"
          >
            Sign out and start again
          </button>
        </>
      )}
      <noscript>Enable JavaScript to verify your sign-in.</noscript>
      <a className="text-link" href="/login">
        Back to sign-in
      </a>
    </div>
  );
}
