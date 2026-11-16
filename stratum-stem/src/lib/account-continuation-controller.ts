import { AccountContinuationFailed, continueAccountCallback } from "./account-continuation-request";

export type AccountContinuationView =
  | "ready"
  | "working"
  | "verified"
  | "denied"
  | "cleanup"
  | "unknown"
  | "prepare_failed"
  | "interrupted"
  | "cleared";
export const accountContinuationMessages: Record<AccountContinuationView, string> = {
  ready:
    "Continue only if you started this sign-in or email confirmation in this browser. No exchange occurs until you select Continue.",
  working: "Checking the browser-bound continuation. Do not submit again while it is pending.",
  verified:
    "Your Auth identity was verified. A customer account and legal acceptance have not been created by this step.",
  denied:
    "This continuation was not accepted. The link may be expired, already used, or from a different browser. No successful sign-in is confirmed here.",
  cleanup:
    "Sign-in was not completed. The server reported provider acknowledgement of cleanup of the observed new session. Cookie expiry is not an independent revocation test. This is not customer onboarding.",
  unknown:
    "The sign-in or cleanup outcome is unknown. Do not repeat this submitted continuation. Aborting or closing the page does not revoke a provider session.",
  prepare_failed:
    "Account continuation could not be prepared. No callback POST was attempted. You may explicitly try preparation again while the link is still valid.",
  interrupted:
    "Continuation preparation was interrupted before a callback POST was attempted. No sign-in is confirmed. This control remains disabled; returning here does not retry preparation or exchange.",
  cleared:
    "The earlier identity verification display has been cleared. No current sign-in is confirmed here. This submitted continuation remains disabled and will not be repeated.",
};

/** Presentation ownership only; the server independently verifies the sealed handoff and selected flow. */
export function createAccountContinuationController(
  enabled: boolean,
  deliver: (view: AccountContinuationView) => void,
  request: typeof continueAccountCallback = continueAccountCallback,
) {
  const available = enabled === true;
  let mounted = false;
  let generation = 0;
  let locked = false;
  let attempted = false;
  let suspended = false;
  let interrupted = false;
  let view: AccountContinuationView = "ready";
  let pending: AbortController | undefined;
  const publish = (next: AccountContinuationView) => {
    view = next;
    if (mounted) deliver(next);
  };
  const clearVerifiedDisplay = () => {
    if (view === "verified") publish("cleared");
  };
  const interruptPending = () => {
    if (!pending) return;
    const cancellation = pending;
    pending = undefined;
    generation += 1;
    interrupted = true;
    locked = true;
    cancellation.abort();
    // The request marks attempted synchronously immediately before its fixed callback POST.
    publish(attempted ? "unknown" : "interrupted");
  };
  const canStart = () => available && mounted && !locked && !suspended && !interrupted;
  return {
    available,
    canStart,
    // A retained verification presentation is not continuing identity or account authority.
    canFollowAccount() {
      return available && mounted && !suspended && !interrupted && view === "verified";
    },
    activate() {
      mounted = true;
      publish(view);
    },
    deactivate() {
      mounted = false;
      interruptPending();
      generation += 1;
      clearVerifiedDisplay();
    },
    suspend() {
      suspended = true;
      interruptPending();
      clearVerifiedDisplay();
    },
    // Resume visibility only. Never retry preparation, release a server claim or repeat exchange.
    resume() {
      suspended = false;
    },
    async start(): Promise<void> {
      if (!canStart()) return;
      locked = true;
      const current = ++generation;
      const cancellation = new AbortController();
      pending = cancellation;
      const active = () => mounted && generation === current && !cancellation.signal.aborted;
      try {
        publish("working");
        const reply = await request(cancellation.signal, () => {
          attempted = true;
        });
        // Even a missing injected transport marker must not reopen a completed submission.
        attempted = true;
        if (!active()) return;
        if (reply.state === "identity_verified") publish("verified");
        else if (reply.state === "denied") publish("denied");
        else if (reply.state === "cleanup")
          publish(reply.provider === "provider_acknowledged" ? "cleanup" : "unknown");
        else publish("unknown");
      } catch (error) {
        if (!(error instanceof AccountContinuationFailed) || error.mutationAttempted)
          attempted = true;
        if (active()) publish(attempted ? "unknown" : "prepare_failed");
      } finally {
        if (generation === current) {
          pending = undefined;
          // Only a known, owned preparation-only failure allows a new explicit preparation.
          if (!attempted) locked = false;
        }
      }
    },
  };
}
