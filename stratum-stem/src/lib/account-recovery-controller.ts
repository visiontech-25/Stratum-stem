import type { AccountRecoveryReply } from "./account-recovery-contract";
import { accountRecoveryPassword } from "./account-recovery-contract";
import { AccountRecoveryRequestFailure, requestAccountRecovery } from "./account-recovery-request";

export type AccountRecoveryView =
  | {
      state:
        "ready" | "working" | "invalid" | "interrupted" | "expired" | "prepare_failed" | "unknown";
    }
  | { state: "reply"; reply: AccountRecoveryReply };

/** Owns one explicit completion without mount-time work, recovered session or mutation retries.
 * @param enabled Configuration/presentation inspection only, never identity admission.
 * @param deliver Receives secret-free evidence; known replies survive expiry and hide/leave.
 * @param clearSecrets Clears uncontrolled password inputs synchronously before awaits and on exit.
 * @returns A retained lifecycle control. Its two-minute document window cannot extend server expiry.
 */
export function createAccountRecoveryController(
  enabled: boolean,
  deliver: (view: AccountRecoveryView) => void,
  clearSecrets: () => void,
) {
  const available = enabled === true;
  const deadline = Date.now() + 120000;
  let mounted = false,
    suspended = true,
    terminal = false,
    working = false,
    attempted = false,
    generation = 0;
  let pending: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let view: AccountRecoveryView = { state: "ready" };
  const publish = (next: AccountRecoveryView) => {
    view = next;
    if (mounted) deliver(next);
  };
  const withdraw = (state: "expired" | "interrupted") => {
    terminal = true;
    generation += 1;
    pending?.abort();
    pending = undefined;
    clearTimeout(timer);
    clearSecrets();
    if (view.state !== "reply") publish({ state: working && attempted ? "unknown" : state });
    working = false;
  };
  const canStart = () =>
    available && mounted && !suspended && !terminal && !working && Date.now() < deadline;
  return {
    available,
    canStart,
    activate() {
      mounted = true;
      clearSecrets();
      deliver(view);
      if (available && !terminal)
        timer = setTimeout(() => withdraw("expired"), Math.max(0, deadline - Date.now()));
    },
    deactivate() {
      mounted = false;
      if (working || attempted || terminal) withdraw("interrupted");
      else {
        clearTimeout(timer);
        clearSecrets();
      }
    },
    suspend() {
      suspended = true;
      withdraw("interrupted");
    },
    resume() {
      suspended = false;
    },
    async start(input: unknown): Promise<void> {
      if (!canStart()) {
        clearSecrets();
        return;
      }
      working = true; // Reserve before parsing fields or publishing state.
      let command: ReturnType<typeof accountRecoveryPassword.parse>;
      try {
        command = accountRecoveryPassword.parse(input);
      } catch {
        clearSecrets();
        working = false;
        publish({ state: "invalid" });
        return;
      }
      clearSecrets();
      const current = ++generation,
        cancellation = new AbortController();
      pending = cancellation;
      const active = () =>
        mounted && !suspended && current === generation && !cancellation.signal.aborted;
      publish({ state: "working" });
      try {
        const reply = await requestAccountRecovery(command, cancellation.signal, () => {
          if (!active() || Date.now() >= deadline) throw new AccountRecoveryRequestFailure(false);
          attempted = true;
        });
        if (active()) {
          terminal = true;
          publish({ state: "reply", reply });
        }
      } catch (error) {
        if (active()) {
          terminal = true;
          publish({
            state:
              attempted || (error instanceof AccountRecoveryRequestFailure && error.attempted)
                ? "unknown"
                : "prepare_failed",
          });
        }
      } finally {
        clearSecrets();
        if (current === generation) {
          working = false;
          pending = undefined;
          clearTimeout(timer);
        }
      }
    },
  };
}
