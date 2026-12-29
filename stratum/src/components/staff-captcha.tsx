"use client";

import Script from "next/script";
import { useEffect, useRef, useState } from "react";

type Turnstile = {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      "response-field": false;
      retry: "never";
      "refresh-expired": "never";
      "refresh-timeout": "never";
      callback: (token: string) => void;
      "error-callback": () => true;
      "expired-callback": () => void;
      "timeout-callback": () => void;
    },
  ) => string;
  remove: (widget: string) => void;
};

/** Managed Cloudflare check for one staff password attempt; no provider secret or credential storage.
 * @param siteKey Public widget key (20–128 provider-safe characters), matching Supabase's Turnstile secret.
 * @param nonce Request CSP nonce; malformed values prevent loading.
 * @param resetVersion Incremented when the parent form resets; expired/hidden checks clear the token.
 * @param onToken Receives a bounded single-use token, or null when it must not be submitted.
 * @returns An accessible check with loading/failure messages; failures require a reload, never an automatic retry.
 */
export function StaffCaptcha({
  siteKey,
  nonce,
  resetVersion,
  onToken,
}: {
  siteKey: string;
  nonce: string;
  resetVersion: number;
  onToken: (token: string | null) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState<{ version: number; text: string } | null>(null);
  const valid = /^[A-Za-z0-9_-]{20,128}$/.test(siteKey) && /^[A-Za-z0-9+/]{32}$/.test(nonce);

  useEffect(() => {
    if (loaded || failed || !valid) return;
    const timer = setTimeout(() => {
      setFailed(true);
      onToken(null);
    }, 15_000);
    return () => clearTimeout(timer);
  }, [loaded, failed, valid, onToken]);

  useEffect(() => {
    if (!loaded || failed || !valid || !container.current) return;
    let active = true;
    let widget: string | undefined;
    const api = (window as unknown as { turnstile?: Turnstile }).turnstile;
    const clear = (text: string) => {
      if (!active) return;
      onToken(null);
      setMessage({ version: resetVersion, text });
      active = false;
    };
    const hide = () => {
      if (document.visibilityState !== "visible") {
        clear("Security check cleared. Reload to verify again.");
        active = false;
      }
    };
    // A background tab may finish loading or reset while hidden. Wait for the first
    // visible presentation of this generation; never reuse a cleared check.
    const renderWhenVisible = () => {
      if (!active || document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", renderWhenVisible);
      try {
        if (!api || typeof api.render !== "function" || typeof api.remove !== "function")
          throw new Error("Security check unavailable.");
        if (document.visibilityState !== "visible" || !container.current) return;
        widget = api.render(container.current, {
          sitekey: siteKey,
          "response-field": false,
          retry: "never",
          "refresh-expired": "never",
          "refresh-timeout": "never",
          callback: (token) => {
            if (!active || document.visibilityState !== "visible") return;
            if (!/^[A-Za-z0-9_.-]{1,2048}$/.test(token)) {
              clear("Security check failed. Reload to try again.");
              return;
            }
            onToken(token);
            setMessage({ version: resetVersion, text: "Security check complete." });
          },
          "error-callback": () => {
            clear("Security check failed. Reload to try again.");
            return true;
          },
          "expired-callback": () => clear("Security check expired. Reload to verify again."),
          "timeout-callback": () => clear("Security check timed out. Reload to verify again."),
        });
        document.addEventListener("visibilitychange", hide);
        window.addEventListener("pagehide", hide);
      } catch {
        setFailed(true);
        onToken(null);
      }
    };
    queueMicrotask(() => {
      if (!active) return;
      if (document.visibilityState === "visible") renderWhenVisible();
      else document.addEventListener("visibilitychange", renderWhenVisible);
    });
    return () => {
      active = false;
      onToken(null);
      document.removeEventListener("visibilitychange", renderWhenVisible);
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", hide);
      if (widget !== undefined && api) api.remove(widget);
    };
  }, [loaded, failed, valid, siteKey, resetVersion, onToken]);

  const state =
    failed || !valid
      ? "error"
      : message?.text === "Security check complete." && message.version === resetVersion
        ? "verified"
        : loaded
          ? "ready"
          : "loading";
  return (
    <div
      className="captcha-card"
      data-captcha-state={state}
      aria-describedby="staff-captcha-status"
    >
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
          <strong>Browser security check</strong>
          <p id="staff-captcha-status" className="small-note" role="status" aria-live="polite">
            {failed || !valid
              ? "Security check unavailable. Reload after checking setup."
              : message?.version === resetVersion
                ? message.text
                : loaded
                  ? "Complete the security check to enable Sign in."
                  : "Loading security check…"}
          </p>
        </div>
      </div>
      <div ref={container} className="captcha-mount" />
      {valid && !failed && (
        <Script
          id="staff-turnstile"
          src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
          nonce={nonce}
          strategy="afterInteractive"
          onReady={() => setLoaded(true)}
          onError={() => {
            setFailed(true);
            onToken(null);
          }}
        />
      )}
    </div>
  );
}
