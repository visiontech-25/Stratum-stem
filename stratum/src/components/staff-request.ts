"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  parseStaffMfaFailure,
  parseStaffSuccess,
  staffEndpoints,
  staffMfaFailureMessage,
  staffSuccessMessage,
  type StaffClientCommand,
} from "../lib/staff-response-contract";
import { staffBoundedJson } from "../lib/staff-browser-http";

const CSRF = /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/;

async function formToken(signal: AbortSignal): Promise<string> {
  const { status, body } = await staffBoundedJson("/auth/csrf", { method: "GET" }, signal);
  if (
    status !== 200 ||
    Object.keys(body).length !== 2 ||
    body.ok !== true ||
    typeof body.csrf !== "string" ||
    !CSRF.test(body.csrf)
  )
    throw new Error("Form unavailable.");
  return body.csrf;
}

/** No Auth SDK, credential storage, private cookie access or automatic mutation retries.
 * @param enabled False for an incomplete runtime; no form-token or mutation request is made.
 * @returns Protected request state and single-attempt operations; unavailable requests return null.
 */
export function useStaffRequest(enabled = true) {
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sessionConflict, setSessionConflict] = useState(false);
  const [message, setMessage] = useState(
    enabled ? "Preparing sign-in…" : "Sign-in is not available yet.",
  );
  const locked = useRef(false);
  const mounted = useRef(false);
  const generation = useRef(0);
  const preparedGeneration = useRef<number | null>(null);
  const interrupted = useRef(false);
  const pending = useRef<AbortController | null>(null);
  const suspended = useRef(false);
  // Opt-in presentation suspension: never rolls back a POST or reopens an interrupted operation.
  const suspend = useCallback(() => {
    suspended.current = true;
    if (!pending.current) return;
    interrupted.current = true;
    preparedGeneration.current = null;
    generation.current += 1;
    pending.current.abort();
    setReady(false);
    setBusy(false);
    setMessage(
      "The request was interrupted. Its outcome is unknown; this form remains disabled. No operation will be repeated automatically. Check your sign-in and session state.",
    );
  }, []);
  const resume = useCallback(() => {
    suspended.current = false;
  }, []);
  useEffect(() => {
    mounted.current = true;
    const currentGeneration = ++generation.current;
    preparedGeneration.current = null;
    const controller = new AbortController();
    const active = () => mounted.current && generation.current === currentGeneration;
    const cleanup = () => {
      preparedGeneration.current = null;
      // Reactivation is not permission to retry an interrupted request, even before POST.
      if (pending.current) {
        interrupted.current = true;
        setMessage(
          "The previous request was interrupted. This form remains disabled; do not repeat a submitted operation or assume failure or success. Check your sign-in and session state.",
        );
      }
      setReady(false);
      setBusy(false);
      mounted.current = false;
      controller.abort();
      // Transport cancellation cannot undo or establish the result of an attempted POST.
      pending.current?.abort();
    };
    if (!enabled || locked.current || interrupted.current) {
      // Keep a settled mutation's outcome visible; preparation must not reopen it.
      return cleanup;
    }
    void formToken(AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]))
      .then(() => {
        if (active()) {
          preparedGeneration.current = currentGeneration;
          setReady(true);
          setMessage("Protected form ready.");
        }
      })
      .catch(() => {
        if (active())
          setMessage(
            "The protected form is unavailable. Reload to try again. No operation was submitted.",
          );
      });
    return cleanup;
  }, [enabled]);

  function canSubmit() {
    return (
      enabled &&
      !locked.current &&
      !interrupted.current &&
      !suspended.current &&
      ready &&
      mounted.current &&
      preparedGeneration.current === generation.current
    );
  }
  async function submit<Command extends StaffClientCommand>(
    command: Command,
    fields: Record<string, string>,
  ) {
    if (!canSubmit()) return null;
    // Snapshot the command's fields before nonce preparation yields to caller code.
    const input = { ...fields };
    const endpoint = Object.hasOwn(staffEndpoints, command) ? staffEndpoints[command] : undefined;
    if (
      !endpoint ||
      (endpoint === "/api/staff/sessions" ? input.kind !== command : Object.hasOwn(input, "kind"))
    ) {
      setMessage("The request command was not accepted. No operation was submitted.");
      return null;
    }
    const currentGeneration = generation.current;
    const active = () => mounted.current && generation.current === currentGeneration;
    const controller = new AbortController();
    pending.current = controller;
    locked.current = true;
    setBusy(true);
    setMessage("Submitting… Do not repeat the operation while its outcome is unknown.");
    let attempted = false;
    let confirmedRead = false;
    try {
      // Read the current signed nonce before each POST; another tab may have rotated it.
      const csrf = await formToken(
        AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      );
      if (!active()) return null;
      attempted = true;
      const { status, body } = await staffBoundedJson(
        endpoint,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ ...input, csrf }),
        },
        AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]),
      );
      if (!active()) return null;
      if (status < 200 || status >= 300) {
        // Accept fetch evidence only on its fixed unavailable status and for this command.
        // This is still terminal: neither attempted nor not-dispatched permits resubmission.
        if (status === 409 && body.ok === false && Object.keys(body).length === 2) {
          if (command === "admit" && body.state === "sign_in_used") {
            setSessionConflict(true);
            setMessage(
              "This sign-in already opened a workspace. Sign out and start again with a new sign-in.",
            );
            return null;
          }
          if (
            typeof body.message === "string" &&
            (command === "google" ||
              command === "password" ||
              command === "admit" ||
              command === "cancel")
          ) {
            setSessionConflict(true);
            setMessage(
              "There’s already a staff sign-in in this browser. Check your workspace before starting again.",
            );
            return null;
          }
        }
        if (
          status === 401 &&
          (command === "factors" || command === "admit" || command === "cancel")
        ) {
          setMessage("We couldn’t verify your sign-in. Return to sign-in to continue.");
          return null;
        }
        const mfaFailure = status === 503 ? parseStaffMfaFailure(command, body) : null;
        if (command === "admit" || command === "factors") {
          setMessage(
            status === 429
              ? "Too many attempts. Please wait before starting a new sign-in."
              : command === "factors"
                ? "We couldn’t load your authenticator. Check your sign-in before continuing."
                : mfaFailure
                  ? "Verification wasn’t confirmed. No workspace was opened by this request. Don’t reuse the code."
                  : "We couldn’t confirm whether your workspace opened. Check it first. Don’t submit the code again.",
          );
          return null;
        }
        setMessage(
          mfaFailure
            ? staffMfaFailureMessage(mfaFailure)
            : status === 429
              ? "Too many attempts. This form is disabled; do not repeat the submitted operation. Check your sign-in and session state."
              : "The request was not confirmed. This form is disabled; do not repeat the submitted operation. Check your sign-in and session state.",
        );
        return null;
      }
      const result = parseStaffSuccess(command, body);
      confirmedRead = command === "list" || command === "factors";
      setMessage(staffSuccessMessage(command, result));
      return result;
    } catch {
      if (active())
        setMessage(
          attempted
            ? "No result was confirmed. The server may have completed the request. This form is disabled; do not repeat the submitted operation. Check session state; do not assume failure or success."
            : "The protected form is unavailable. No operation was submitted.",
        );
      return null;
    } finally {
      if (pending.current === controller) pending.current = null;
      // Cancellation or a rejected/malformed reply cannot undo an attempted POST.
      // Only validated read-only session/factor lists may unlock after a POST.
      const terminal = attempted && !confirmedRead;
      locked.current = terminal;
      if (active()) {
        setBusy(false);
        if (terminal) setReady(false);
      }
    }
  }
  return { ready, busy, message, sessionConflict, setMessage, canSubmit, submit, suspend, resume };
}

export const staffNavigationFailureMessage =
  "The response was accepted, but the next screen could not be opened. No operation was repeated. Use the navigation links to check your sign-in and session state.";

/** Opens only fixed acknowledged staff destinations; never repeats the accepted operation.
 * @returns False for an unsupported path or a navigation failure.
 */
export function navigateStaff(next: unknown): boolean {
  if (next !== "/" && next !== "/login" && next !== "/mfa" && next !== "/sessions") return false;
  try {
    window.location.assign(next);
    return true;
  } catch {
    // Navigation failure does not undo an accepted response or authorize a retry.
    return false;
  }
}
