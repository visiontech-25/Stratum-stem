export function SignInUnavailable() {
  return (
    <div className="sign-in-unavailable">
      <p id="auth-status" className="auth-status" role="status">
        Authentication is not enabled. Do not enter real credentials in this preview.
      </p>
      <button
        className="button button-outline"
        type="button"
        disabled
        aria-describedby="auth-status"
      >
        Continue with Google — unavailable
      </button>
      <div className="auth-divider">
        <span>or use email</span>
      </div>
      <fieldset disabled aria-describedby="auth-status">
        <legend className="sr-only">Email sign-in and confirmation requests are unavailable</legend>
        <label htmlFor="email">Email address</label>
        <input id="email" type="email" autoComplete="off" placeholder="Not enabled" />
        <label htmlFor="password">Password</label>
        <input id="password" type="password" autoComplete="off" placeholder="Not enabled" />
        <button
          className="button button-primary"
          type="button"
          disabled
          aria-describedby="auth-status"
        >
          Sign in — unavailable
        </button>
        <button
          className="button button-outline"
          type="button"
          disabled
          aria-describedby="auth-status"
        >
          Request new identity confirmation — unavailable
        </button>
        <button
          className="button button-outline"
          type="button"
          disabled
          aria-describedby="auth-status"
        >
          Resend signup confirmation email — unavailable
        </button>
      </fieldset>
      <p className="small-note">
        No form submission, credential storage, sign-in or confirmation request is available.
      </p>
    </div>
  );
}
