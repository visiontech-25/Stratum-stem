"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import {
  accountInitiationMessages,
  createAccountInitiationController,
  type AccountInitiationAccess,
  type AccountInitiationView,
} from "@/lib/account-initiation-controller";
import type { AccountInitiation } from "@/lib/account-initiation-request";
import { GoogleMark } from "./google-mark";
import { PasswordToggle } from "./password-toggle";

/** Email/Google identity form with explicit setup feedback and no automatic identity requests.
 * @param access Reviewed public-only presentation values; disabled access prevents transport.
 * @param mode Login by default; signup collects a display name and confirms the new password locally.
 * @param recoveryOnly Selects the email-only recovery flow instead of login/signup.
 */
export function AccountInitiationControl({
  access,
  recoveryOnly = false,
  mode = "login",
}: {
  access: AccountInitiationAccess;
  recoveryOnly?: boolean;
  mode?: "login" | "signup";
}) {
  const [view, setView] = useState<AccountInitiationView>({ state: "ready" });
  const [visible, setVisible] = useState(false);
  const [setupRequested, setSetupRequested] = useState(false);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [confirmationVisible, setConfirmationVisible] = useState(false);
  const instance = `account-${useId().replace(/[^A-Za-z0-9_-]/g, "_")}`;
  const email = useRef<HTMLInputElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const fullName = useRef<HTMLInputElement>(null);
  const confirmation = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const application = useRef<HTMLDivElement>(null);
  const hosted = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  // Configuration is immutable for this document/control; do not reopen requests on prop changes.
  const [controller] = useState(() => createAccountInitiationController(access, setView));
  useEffect(() => {
    controller.activate();
    const clearFields = () => {
      setPasswordVisible(false);
      setConfirmationVisible(false);
      form.current?.reset();
      if (email.current) email.current.value = "";
      if (password.current) password.current.value = "";
      if (fullName.current) fullName.current.value = "";
      if (confirmation.current) {
        confirmation.current.value = "";
        confirmation.current.setCustomValidity("");
      }
    };
    clearFields();
    const hide = () => {
      setVisible(false);
      clearFields();
      controller.suspend();
    };
    const visibility = () => {
      if (document.visibilityState !== "visible") hide();
      else {
        controller.resume();
        setVisible(true);
      }
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", visibility);
    visibility();
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", visibility);
      controller.deactivate();
      clearFields();
    };
  }, [controller]);
  useEffect(() => {
    if (
      visible &&
      document.visibilityState === "visible" &&
      view.state !== "ready" &&
      view.state !== "working" &&
      view.state !== "cleared"
    )
      status.current?.focus();
  }, [view, visible]);

  function initiate(command: AccountInitiation) {
    if (!visible || document.visibilityState !== "visible") return;
    if (!controller.available) {
      form.current?.reset();
      confirmation.current?.setCustomValidity("");
      setSetupRequested(true);
      status.current?.focus();
      return;
    }
    if (
      !controller.canStart() ||
      (recoveryOnly && command !== "recover") ||
      (!recoveryOnly && command === "recover")
    )
      return;
    if (command === "resend" || command === "recover") {
      if (!email.current?.reportValidity()) return;
    } else if (command !== "google") {
      if (command === "signup")
        confirmation.current?.setCustomValidity(
          confirmation.current.value === password.current?.value ? "" : "The passwords must match.",
        );
      if (!form.current?.reportValidity()) return;
    }
    void controller.start(command, {
      readEmail: () => email.current?.value ?? "",
      readCredentials: () => ({
        email: email.current?.value ?? "",
        password: password.current?.value ?? "",
        ...(command === "signup" ? { fullName: fullName.current?.value ?? "" } : {}),
      }),
      clearPassword: () => {
        setPasswordVisible(false);
        setConfirmationVisible(false);
        if (password.current) password.current.value = "";
        if (confirmation.current) {
          confirmation.current.value = "";
          confirmation.current.setCustomValidity("");
        }
      },
      containers: () =>
        command === "signup" || command === "resend" || command === "recover"
          ? { application: application.current!, hosted: hosted.current! }
          : command === "google"
            ? { application: application.current! }
            : { hosted: hosted.current! },
    });
  }

  const available =
    visible &&
    (view.state === "ready" || view.state === "invalid" || view.state === "prepare_failed");
  return (
    <div className="sign-in-unavailable account-initiation" aria-busy={view.state === "working"}>
      <p
        ref={status}
        className="auth-status"
        id={`${instance}-status`}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        tabIndex={-1}
      >
        {!controller.available
          ? setupRequested
            ? "Sign-in is paused pending security review activation and matching app domain configuration. Your entries were cleared; no request was sent."
            : "Sign-in is paused pending final review activation for this domain. You can browse all public pages without an account."
          : accountInitiationMessages[view.state]}
      </p>
      <form
        ref={form}
        onReset={() => {
          setPasswordVisible(false);
          setConfirmationVisible(false);
        }}
        onSubmit={(event) => {
          event.preventDefault();
          initiate(recoveryOnly ? "recover" : mode === "signup" ? "signup" : "password");
        }}
      >
        <fieldset disabled={!available} aria-describedby={`${instance}-status ${instance}-limits`}>
          <legend className="sr-only">
            {recoveryOnly
              ? "Request a customer recovery email"
              : mode === "signup"
                ? "Create an account with email"
                : "Sign in with email"}
          </legend>
          {!recoveryOnly && mode === "signup" && (
            <>
              <label htmlFor={`${instance}-name`}>Full name</label>
              <input
                ref={fullName}
                id={`${instance}-name`}
                autoComplete="name"
                maxLength={120}
                required
              />
            </>
          )}
          <label htmlFor={`${instance}-email`}>Email address</label>
          <input
            ref={email}
            id={`${instance}-email`}
            type="email"
            autoComplete="email"
            maxLength={320}
            required
          />
          {recoveryOnly ? (
            <>
              <p className="small-note" id={`${instance}-limits`}>
                Enter your account email to request a recovery link.
              </p>
              <button className="button button-primary" type="submit">
                Request recovery email once
              </button>
            </>
          ) : (
            <>
              <label htmlFor={`${instance}-password`}>Password</label>
              <div className="password-field">
                <input
                  ref={password}
                  id={`${instance}-password`}
                  type={passwordVisible ? "text" : "password"}
                  autoComplete={mode === "signup" ? "new-password" : "current-password"}
                  minLength={mode === "signup" ? 12 : undefined}
                  maxLength={1024}
                  required
                  onInput={() => confirmation.current?.setCustomValidity("")}
                />
                <PasswordToggle
                  visible={passwordVisible}
                  controls={`${instance}-password`}
                  onToggle={() => setPasswordVisible((value) => !value)}
                />
              </div>
              {mode === "signup" && (
                <>
                  <label htmlFor={`${instance}-confirmation`}>Confirm password</label>
                  <div className="password-field">
                    <input
                      ref={confirmation}
                      id={`${instance}-confirmation`}
                      type={confirmationVisible ? "text" : "password"}
                      autoComplete="new-password"
                      minLength={12}
                      maxLength={1024}
                      required
                      onInput={() => confirmation.current?.setCustomValidity("")}
                    />
                    <PasswordToggle
                      visible={confirmationVisible}
                      controls={`${instance}-confirmation`}
                      label="confirm password"
                      onToggle={() => setConfirmationVisible((value) => !value)}
                    />
                  </div>
                </>
              )}
              <p className="small-note" id={`${instance}-limits`}>
                {mode === "signup"
                  ? "Use at least 12 characters for your password."
                  : "Use the password for your account."}
              </p>
              <button className="button button-primary" type="submit">
                {mode === "signup" ? "Create account with email" : "Sign in with email"}
              </button>
              <div className="auth-divider">
                <span>or</span>
              </div>
              <button
                className="button button-outline"
                type="button"
                disabled={!available}
                aria-describedby={`${instance}-status`}
                onClick={() => initiate("google")}
              >
                <GoogleMark /> Continue with Google
              </button>
              <button
                className="button button-outline"
                type="button"
                onClick={() => initiate("resend")}
              >
                Send confirmation email again
              </button>
            </>
          )}
        </fieldset>
      </form>
      <div className="captcha-card" aria-label="Security verification">
        <div className="captcha-card-head">
          <svg
            className="captcha-shield"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
            <path d="m9 12 2 2 4-4" />
          </svg>
          <div>
            <strong>Security check</strong>
            <span>Protected by Cloudflare Turnstile verification.</span>
          </div>
        </div>
        <div className="account-challenges">
          <div ref={application} id={`${instance}-application`} />
          <div ref={hosted} id={`${instance}-hosted`} />
        </div>
      </div>
      {visible && view.state === "provider_redirect" && (
        <a
          className="button button-primary"
          href={view.url}
          referrerPolicy="no-referrer"
          onClick={(event) => {
            if (document.visibilityState !== "visible" || !controller.canFollowProvider(view.url))
              event.preventDefault();
          }}
        >
          <GoogleMark /> Continue to Google sign-in
        </a>
      )}
      {visible && view.state === "session_conflict" && (
        <>
          <a className="button button-primary" href="/account">
            Check my customer session
          </a>
          <a className="text-link" href="/account/settings#sign-out">
            Sign out in Settings
          </a>
        </>
      )}
      {visible && view.state === "identity_verified" && (
        <Link
          className="text-link"
          href="/account"
          prefetch={false}
          onClick={(event) => {
            if (document.visibilityState !== "visible" || !controller.canFollowAccount())
              event.preventDefault();
          }}
        >
          Continue to your customer account
        </Link>
      )}
      {mode === "signup" && !recoveryOnly && (
        <p className="notice-footnote">Check your inbox to confirm your email after signing up.</p>
      )}
    </div>
  );
}
