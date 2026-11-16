/** Renders an accessible admission-denied page and fixed recovery links; takes no private data. */
export function StaffPageUnavailable() {
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" tabIndex={-1} className="simple-page page-gutter">
        <h1>Private access unavailable</h1>
        <p role="status">
          Current private admission could not be confirmed. No workspace or editor has been opened.
        </p>
        <p>
          Access may have expired or been revoked, or a required service may be unavailable. Do not
          repeat an uncertain sign-in or MFA operation. An existing private handle is not proof of
          access; it cannot be replaced by clearing a cookie.
        </p>
        <a className="text-link" href="/login">
          Return to sign-in assistance
        </a>
        <a className="text-link" href="/staff-reconciliation">
          Reconcile your own stale session without renewing its handle
        </a>
        <a className="text-link" href="/staff-policy">
          Review current own staff policy through separate verified requests
        </a>
      </main>
    </>
  );
}
