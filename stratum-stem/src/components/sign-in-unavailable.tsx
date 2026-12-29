export function SignInUnavailable() {
  return (
    <div className="sign-in-unavailable">
      <p id="auth-status" className="auth-status" role="status">
        Sign-in is currently paused while account access is configured. Do not enter real
        credentials.
      </p>
      <button
        className="button button-outline"
        type="button"
        disabled
        aria-describedby="auth-status"
      >
        Continue with Google — paused
      </button>
      <div className="auth-divider">
        <span>or use email</span>
      </div>
      <fieldset disabled aria-describedby="auth-status">
        <legend className="sr-only">Email sign-in is paused</legend>
        <label htmlFor="email">Email address</label>
        <input id="email" type="email" autoComplete="off" placeholder="Unavailable" />
        <label htmlFor="password">Password</label>
        <input id="password" type="password" autoComplete="off" placeholder="Unavailable" />
        <button
          className="button button-primary"
          type="button"
          disabled
          aria-describedby="auth-status"
        >
          Sign in — paused
        </button>
      </fieldset>
      <p className="small-note">
        You can browse all public pages and submit project inquiries without an account.
      </p>
    </div>
  );
}
