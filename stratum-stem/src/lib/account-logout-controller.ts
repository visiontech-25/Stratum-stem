import { AccountLogoutFailed, requestAccountLogout } from "./account-logout-request";

export type AccountLogoutView =
  | "ready"
  | "working"
  | "prepare_failed"
  | "interrupted"
  | "signed_out"
  | "provider_unconfirmed"
  | "denied"
  | "unknown";
export const accountLogoutMessages: Record<AccountLogoutView, string> = {
  ready: "Sign out of your customer account in this browser. Other devices stay signed in.",
  working: "Signing out…",
  prepare_failed: "We couldn't start sign-out. Reload this page to try again.",
  interrupted: "Sign-out was interrupted before it started. Reload this page to start again.",
  signed_out: "You’re signed out of your customer account in this browser.",
  provider_unconfirmed:
    "Access to this account is blocked here, but the sign-in provider hasn't confirmed sign-out. Close this browser on shared devices.",
  denied:
    "We couldn't confirm an active sign-in to end. Check your account before leaving this device.",
  unknown:
    "We couldn't confirm sign-out. Check your account before leaving this device. We won't repeat the request.",
};

/** Captured presentation decision only; authorization remains in the server handler. */
export function createAccountLogoutController(
  enabled: boolean,
  deliver: (view: AccountLogoutView) => void,
  request: typeof requestAccountLogout = requestAccountLogout,
) {
  const available = enabled === true;
  let mounted = false;
  let generation = 0;
  let locked = false;
  let attempted = false;
  let suspended = false;
  let interrupted = false;
  let view: AccountLogoutView = "ready";
  let pending: AbortController | undefined;
  const publish = (next: AccountLogoutView) => {
    view = next;
    if (mounted) deliver(next);
  };
  const interruptPending = () => {
    if (!pending) return;
    const cancellation = pending;
    pending = undefined;
    generation += 1;
    interrupted = true;
    locked = true;
    cancellation.abort();
    // The request marks attempted synchronously immediately before its fixed POST.
    publish(attempted ? "unknown" : "interrupted");
  };
  const canStart = () => available && mounted && !locked && !suspended && !interrupted;
  return {
    available,
    canStart,
    activate() {
      mounted = true;
      publish(view);
    },
    deactivate() {
      mounted = false;
      interruptPending();
      generation += 1;
    },
    suspend() {
      suspended = true;
      interruptPending();
    },
    // Restoration releases visibility only, never an interrupted or submitted operation.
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
        // A completed transport must not reopen even if an injected marker was absent.
        attempted = true;
        if (!active()) return;
        if (reply.state === "signed_out") publish("signed_out");
        else if (reply.state === "logout_unconfirmed") publish("provider_unconfirmed");
        else if (reply.state === "denied") publish("denied");
        else publish("unknown");
      } catch (error) {
        if (!(error instanceof AccountLogoutFailed) || error.mutationAttempted) attempted = true;
        if (active()) publish(attempted ? "unknown" : "prepare_failed");
      } finally {
        if (generation === current) {
          pending = undefined;
          if (!attempted) locked = false;
        }
      }
    },
  };
}
