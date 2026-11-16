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
  ready:
    "No session or customer data is loaded here. You may explicitly request sign-out of the current account session.",
  working:
    "Requesting server-side session denial and provider sign-out. Do not submit another request.",
  prepare_failed:
    "Sign-out could not be prepared. No logout POST was attempted. You may explicitly try preparation again.",
  interrupted:
    "Sign-out preparation was interrupted before a logout POST was attempted. No sign-out is confirmed. This control remains disabled; returning to the page does not retry preparation.",
  signed_out:
    "The server reported shared account-session denial and provider acknowledgement of sign-out. Cookie expiry and acknowledgement are not an independent revocation test.",
  provider_unconfirmed:
    "The server reported shared account-session denial, but provider sign-out was not acknowledged. This submitted request will not be repeated. Access tokens outside participating account routes may remain valid until expiry.",
  denied:
    "Sign-out was not accepted. No successful session denial or provider sign-out is confirmed. Do not repeat this submitted request.",
  unknown:
    "Sign-out outcome is unknown. The server may have completed part or all of it. Closing or aborting this request does not revoke a session. Do not repeat this submitted request.",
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
