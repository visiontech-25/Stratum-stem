"use client";

import { DocumentLink } from "./document-link";
import Link from "next/link";
import { useCallback, useRef, useState, type FormEvent } from "react";
import { navigateStaff, staffNavigationFailureMessage, useStaffRequest } from "./staff-request";
import { useStaffDisplayLifecycle } from "./staff-display-lifecycle";
import { GoogleMark } from "./google-mark";
import { PasswordToggle } from "./password-toggle";
import { StaffCaptcha } from "./staff-captcha";

/** Team identity form; an incomplete runtime explains setup without sending credentials.
 * @param enabled Server-inspected runtime availability; defaults to enabled for existing callers.
 * @param captcha Public Turnstile widget key and request nonce; password submission waits for a fresh check.
 */
export function StaffLogin({
  enabled = true,
  captcha,
}: {
  enabled?: boolean;
  captcha?: { siteKey: string; nonce: string };
}) {
  const [passwordVisible, setPasswordVisible] = useState(false);
  const captchaToken = useRef<string | null>(null);
  const [captchaReady, setCaptchaReady] = useState(false);
  const [captchaReset, setCaptchaReset] = useState(0);
  const receiveCaptcha = useCallback((token: string | null) => {
    captchaToken.current = token;
    setCaptchaReady(token !== null);
  }, []);
  const request = useStaffRequest(enabled);
  const { panel, begin, owns } = useStaffDisplayLifecycle(request);
  async function password(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPasswordVisible(false);
    const form = event.currentTarget;
    if (!enabled) {
      form.reset();
      request.setMessage("Sign-in is not available yet. Your entries were cleared.");
      return;
    }
    const values = new FormData(form);
    const email = values.get("email");
    const password = values.get("password");
    if (typeof email !== "string" || typeof password !== "string") return;
    const token = captchaToken.current;
    if (!token) {
      request.setMessage("Complete the security check before signing in.");
      return;
    }
    receiveCaptcha(null);
    // Capture only this request's values; clear the visible form before awaiting transport.
    const current = begin();
    if (current === null) {
      form.reset();
      return;
    }
    const result = await request.submit("password", { email, password, captcha_token: token });
    if (result && owns(current) && !navigateStaff(result.next))
      request.setMessage(staffNavigationFailureMessage);
  }
  async function google() {
    if (!enabled) {
      panel.current?.querySelectorAll("form").forEach((form) => form.reset());
      request.setMessage(
        "Google sign-in is not available yet. Account access setup is incomplete; Google was not opened.",
      );
      return;
    }
    const current = begin();
    if (current === null) return;
    const result = await request.submit("google", {});
    if (!result || !owns(current) || typeof result.providerUrl !== "string") return;
    try {
      const url = new URL(result.providerUrl);
      const loopback =
        url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
      if (
        (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
        url.pathname !== "/auth/v1/authorize" ||
        url.username ||
        url.password ||
        url.hash ||
        url.searchParams.get("provider") !== "google"
      )
        throw new Error("Invalid destination.");
      // The server has additionally checked the exact configured Auth origin.
      window.location.assign(url.href);
    } catch {
      request.setMessage(
        "The sign-in destination was not accepted. No sign-in success is confirmed.",
      );
    }
  }
  return (
    <div ref={panel} className="staff-form" aria-busy={request.busy}>
      <p id="login-status" className="auth-status" role="status" aria-live="polite">
        {request.message}
      </p>
      <form
        action="/auth/password"
        method="post"
        onSubmit={password}
        onReset={() => {
          setPasswordVisible(false);
          receiveCaptcha(null);
          setCaptchaReset((version) => version + 1);
        }}
      >
        <fieldset
          disabled={request.busy || (enabled && !request.ready)}
          aria-describedby="login-status"
        >
          <legend className="sr-only">Sign in with confirmed email and password</legend>
          <label htmlFor="staff-email">Email address</label>
          <input
            id="staff-email"
            name="email"
            type="email"
            autoComplete="username"
            maxLength={320}
            required
          />
          <label htmlFor="staff-password">Password</label>
          <div className="password-field">
            <input
              id="staff-password"
              name="password"
              type={passwordVisible ? "text" : "password"}
              autoComplete="current-password"
              maxLength={1024}
              required
            />
            <PasswordToggle
              visible={passwordVisible}
              controls="staff-password"
              onToggle={() => setPasswordVisible((value) => !value)}
            />
          </div>
          {enabled && captcha && request.ready && !request.busy && (
            <StaffCaptcha
              siteKey={captcha.siteKey}
              nonce={captcha.nonce}
              resetVersion={captchaReset}
              onToken={receiveCaptcha}
            />
          )}
          <button
            className="button button-primary"
            type="submit"
            disabled={enabled && !captchaReady}
          >
            Sign in
          </button>
        </fieldset>
      </form>
      <div className="auth-divider">
        <span>or</span>
      </div>
      <button
        className="button button-outline"
        type="button"
        onClick={() => void google()}
        disabled={request.busy || (enabled && !request.ready)}
        aria-describedby="login-status"
      >
        <GoogleMark /> Continue with Google
      </button>
      <noscript>
        <p>Please enable JavaScript to sign in.</p>
      </noscript>
      {request.sessionConflict && (
        <DocumentLink className="button button-primary" href="/">
          Check my workspace
        </DocumentLink>
      )}
      <p className="small-note">
        Already signed in?{" "}
        <Link className="text-link" href="/mfa">
          Continue or sign out
        </Link>
        .
      </p>
    </div>
  );
}
