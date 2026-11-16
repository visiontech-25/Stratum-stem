"use client";

import Link from "next/link";
import { useCallback, useState, type FormEvent } from "react";
import { staffSessionProjection, type StaffSessionProjection } from "@/lib/staff-session-contract";
import { navigateStaff, staffNavigationFailureMessage, useStaffRequest } from "./staff-request";
import type { StaffFactorProjection } from "@/lib/staff-factor-contract";
import { StaffFactorSelect } from "./staff-factor-select";
import { useStaffDisplayLifecycle } from "./staff-display-lifecycle";

function SessionTime({ value }: { value: string }) {
  return (
    <time dateTime={value}>
      {new Date(value).toISOString().replace("T", " ").replace(".000Z", " UTC")}
    </time>
  );
}

export function StaffSessions() {
  const request = useStaffRequest();
  const [projection, setProjection] = useState<StaffSessionProjection | null>(null);
  const [factors, setFactors] = useState<StaffFactorProjection["factors"] | null>(null);
  const clearRecords = useCallback(() => {
    setProjection(null);
    setFactors(null);
  }, []);
  const {
    panel,
    cleared,
    begin: beginDisplayOperation,
    owns: ownsDisplay,
  } = useStaffDisplayLifecycle(request, clearRecords);
  async function loadFactors() {
    const current = beginDisplayOperation();
    if (current === null) return;
    setFactors(null);
    const result = await request.submit("factors", {});
    if (result && ownsDisplay(current)) {
      setFactors(result.factors);
      if (result.factors.length === 0)
        request.setMessage(
          "No verified TOTP authenticator was returned. Revocation step-up is unavailable; current-session logout does not require a new factor.",
        );
    }
  }
  async function load() {
    const current = beginDisplayOperation();
    if (current === null) return;
    // Explicit POST only: rendering this page never reads private session records.
    setProjection(null);
    const result = await request.submit("list", { kind: "list" });
    if (!result || !ownsDisplay(current)) return;
    const parsed = staffSessionProjection.safeParse(result.projection);
    if (!parsed.success) {
      request.setMessage("The session projection was not accepted. No session records are shown.");
      return;
    }
    setProjection(parsed.data);
    request.setMessage(
      "Session records loaded through an authorized server operation. Refresh to check current state.",
    );
  }
  async function logout() {
    const current = beginDisplayOperation();
    if (current === null) return;
    setProjection(null);
    setFactors(null);
    const result = await request.submit("logout", { kind: "logout" });
    if (!ownsDisplay(current)) return;
    // Keep provider acknowledgement visible; never hide a partial revocation outcome in a redirect.
    if (result?.providerAcknowledged === true && !navigateStaff(result.next))
      request.setMessage(staffNavigationFailureMessage);
  }
  async function revoke(event: FormEvent<HTMLFormElement>, sessionId?: string) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const code = data.get("code");
    const factorId = data.get("factor_id");
    if (typeof code !== "string" || typeof factorId !== "string" || !factorId) return;
    const current = beginDisplayOperation();
    if (current === null) {
      form.reset();
      return;
    }
    setProjection(null);
    setFactors(null);
    const result = sessionId
      ? await request.submit("revoke", {
          kind: "revoke",
          session_id: sessionId,
          code,
          factor_id: factorId,
        })
      : await request.submit("revoke_all", { kind: "revoke_all", code, factor_id: factorId });
    if (!result || !ownsDisplay(current)) return;
    if (result.providerAcknowledged === true && !navigateStaff(result.next))
      request.setMessage(staffNavigationFailureMessage);
    // A noncurrent private revoke makes no provider-session revocation claim.
    // Require an explicit refresh instead of redisplaying stale records as current.
  }
  const disabled = !request.ready || request.busy;
  return (
    <div ref={panel} className="staff-session-panel" aria-busy={request.busy}>
      <p id="session-status" className="auth-status" role="status" aria-live="polite">
        {request.message}
      </p>
      {cleared && (
        <p className="small-note" role="status">
          No session records or authenticator choices are retained from an earlier display.
          Returning to this page does not reload them. Use an explicit load if this form remains
          available; interruption does not sign out or revoke a session.
        </p>
      )}
      <div className="staff-actions">
        <button
          className="button button-primary"
          type="button"
          disabled={disabled}
          aria-describedby="session-status"
          onClick={() => void load()}
        >
          Load / refresh sessions
        </button>
        <button
          className="button button-outline"
          type="button"
          disabled={disabled}
          aria-describedby="session-status"
          onClick={() => void loadFactors()}
        >
          Load / refresh enrolled authenticators
        </button>
        <button
          className="button button-outline"
          type="button"
          disabled={disabled}
          aria-describedby="session-status"
          onClick={() => void logout()}
        >
          Log out this private session
        </button>
      </div>
      <p className="small-note">
        No session data is included in the page request. Loading, logout and revocation require
        server-verified identity, active membership and a valid private session. Logout needs no new
        code; revocation below needs a fresh TOTP step-up.
      </p>
      {projection && (
        <>
          <h2>Private session records</h2>
          {projection.sessions.length === 0 && (
            <p>No records were returned in this authorized projection.</p>
          )}
          <ul className="staff-session-list">
            {projection.sessions.map((session, index) => (
              <li key={session.id}>
                <h3>
                  {session.is_current ? "This private session" : `Private session ${index + 1}`}
                </h3>
                <p>
                  State at last refresh: <strong>{session.state}</strong>
                </p>
                <dl>
                  <dt>Created (UTC)</dt>
                  <dd>
                    <SessionTime value={session.created_at} />
                  </dd>
                  <dt>Last seen (UTC)</dt>
                  <dd>
                    <SessionTime value={session.last_seen_at} />
                  </dd>
                  <dt>Absolute expiry (UTC)</dt>
                  <dd>
                    <SessionTime value={session.absolute_expires_at} />
                  </dd>
                  {session.revoked_at && (
                    <>
                      <dt>Revoked (UTC)</dt>
                      <dd>
                        <SessionTime value={session.revoked_at} />
                      </dd>
                    </>
                  )}
                </dl>
                {session.state === "active" && (
                  <form
                    action="/api/staff/sessions"
                    method="post"
                    onSubmit={(event) => void revoke(event, session.id)}
                  >
                    <fieldset
                      disabled={disabled || !factors?.length}
                      aria-describedby="session-status"
                    >
                      <legend>
                        Revoke {session.is_current ? "this" : "selected"} private session
                      </legend>
                      <StaffFactorSelect id={`factor-${session.id}`} factors={factors ?? []} />
                      <label htmlFor={`revoke-${session.id}`}>
                        Fresh six-digit authenticator code
                      </label>
                      <input
                        id={`revoke-${session.id}`}
                        name="code"
                        type="text"
                        inputMode="numeric"
                        pattern="[0-9]{6}"
                        minLength={6}
                        maxLength={6}
                        autoComplete="one-time-code"
                        required
                      />
                      <button className="button button-outline" type="submit">
                        Revoke {session.is_current ? "this" : "selected"} private session
                      </button>
                    </fieldset>
                  </form>
                )}
              </li>
            ))}
          </ul>
          {projection.more_available && (
            <p className="small-note">
              Only the first 50 records are displayed. More records exist; this is not a complete
              history.
            </p>
          )}
          <form action="/api/staff/sessions" method="post" onSubmit={(event) => void revoke(event)}>
            <fieldset
              disabled={disabled || !factors?.length}
              aria-describedby="session-status revoke-all-policy"
            >
              <legend>Revoke all private sessions</legend>
              <StaffFactorSelect id="revoke-all-factor" factors={factors ?? []} />
              <label htmlFor="revoke-all-code">Fresh six-digit authenticator code</label>
              <input
                id="revoke-all-code"
                name="code"
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6}"
                minLength={6}
                maxLength={6}
                autoComplete="one-time-code"
                required
              />
              <button className="button button-outline" type="submit">
                Revoke all private sessions and request global Auth sign-out
              </button>
            </fieldset>
          </form>
          <p id="revoke-all-policy" className="small-note">
            This ends the current private session. Private denial is committed before the provider
            request. A provider failure does not undo it, and is not reported as complete Auth
            revocation.
          </p>
        </>
      )}
      <p className="small-note">
        If Auth revocation was not acknowledged after private revocation,{" "}
        <Link className="text-link" href="/mfa">
          retry current Auth sign-out
        </Link>
        . That retry is local only; it does not confirm a previously failed global provider
        sign-out. Expired or stale private handles remain fail-closed; recovery is not implemented
        here.
      </p>
      <noscript>
        <p>
          JavaScript is required for protected session requests. No session records or operations
          are available without it.
        </p>
      </noscript>
      <div className="staff-actions">
        <Link className="text-link" href="/login">
          Sign-in
        </Link>
        <Link className="text-link" href="/setup">
          Implementation status
        </Link>
      </div>
    </div>
  );
}
