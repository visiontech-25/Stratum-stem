import { AccountSessionCheckFailed, requestAccountSession } from "./account-session-request";
import {
  validateAccountSessionReply,
  type AccountSessionSnapshot,
} from "./account-session-contract";

export type AccountSessionView =
  | {
      state:
        | "ready"
        | "working"
        | "prepare_failed"
        | "denied"
        | "unavailable"
        | "unknown"
        | "expired"
        | "cleared"
        | "signing_out";
    }
  | AccountSessionSnapshot;

/** Presentation only. A snapshot never authorizes a subsequent operation. */
export function createAccountSessionController(
  enabled: boolean,
  deliver: (view: AccountSessionView) => void,
  request: typeof requestAccountSession = requestAccountSession,
  clearPresentation: () => void = () => undefined,
) {
  const available = enabled === true;
  let mounted = false;
  let suspended = false;
  let locked = false;
  let signOutStarted = false;
  let generation = 0;
  let pending: AbortController | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const clearExpiry = () => {
    clearTimeout(expiryTimer);
    expiryTimer = undefined;
  };
  const cancel = () => {
    generation += 1;
    pending?.abort();
    pending = undefined;
    clearExpiry();
    locked = signOutStarted;
    clearPresentation();
  };
  const canStart = () => available && mounted && !suspended && !locked && !signOutStarted;
  const armExpiry = (snapshot: AccountSessionSnapshot, current: number) => {
    const expire = () => {
      if (!mounted || generation !== current || signOutStarted) return;
      const remaining = snapshot.expiresAt - Date.now();
      if (remaining <= 0) {
        expiryTimer = undefined;
        clearPresentation();
        deliver({ state: "expired" });
      } else expiryTimer = setTimeout(expire, Math.min(remaining, 2147483647));
    };
    expire();
  };
  return {
    available,
    canStart,
    activate() {
      mounted = true;
      // A resumed effect must not redisplay a snapshot whose expiry timer was cancelled.
      deliver({ state: signOutStarted ? "signing_out" : "ready" });
    },
    deactivate() {
      mounted = false;
      cancel();
    },
    clear() {
      cancel();
      if (mounted) deliver({ state: signOutStarted ? "signing_out" : "cleared" });
    },
    suspend() {
      suspended = true;
      cancel();
      if (mounted) deliver({ state: signOutStarted ? "signing_out" : "cleared" });
    },
    // A new visible, explicit read is allowed; restoration itself never starts one.
    resume() {
      suspended = false;
    },
    beginSignOut() {
      signOutStarted = true;
      cancel();
      if (mounted) deliver({ state: "signing_out" });
    },
    async start(): Promise<void> {
      if (!canStart()) return;
      cancel();
      locked = true;
      const current = generation;
      const cancellation = new AbortController();
      pending = cancellation;
      const active = () =>
        mounted && generation === current && !signOutStarted && !cancellation.signal.aborted;
      try {
        deliver({ state: "working" });
        const reply = await request(cancellation.signal);
        if (!active()) return;
        if (reply.state === "session_checked") {
          // Revalidate expiry at publication, not only when the transport settled.
          const snapshot = validateAccountSessionReply(200, reply);
          if (snapshot.state !== "session_checked") throw new AccountSessionCheckFailed(true);
          deliver(snapshot);
          armExpiry(snapshot, current);
        } else deliver({ state: reply.state });
      } catch (error) {
        if (active())
          deliver({
            state:
              error instanceof AccountSessionCheckFailed && !error.requestAttempted
                ? "prepare_failed"
                : "unknown",
          });
      } finally {
        if (generation === current) {
          pending = undefined;
          locked = signOutStarted;
        }
      }
    },
  };
}
