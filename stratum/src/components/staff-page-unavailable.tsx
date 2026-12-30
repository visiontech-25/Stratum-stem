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
          Your sign-in may have expired, or a service may be down. If you just entered a code, don’t
          send it again. Check your sign-in first.
        </p>
        <a className="button button-primary" href="/mfa">
          Check sign-in or sign out
        </a>
        <a className="text-link" href="/staff-reconciliation">
          Get help with an expired session
        </a>
        <a className="text-link" href="/staff-policy">
          Review staff policies
        </a>
      </main>
    </>
  );
}
