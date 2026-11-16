import type { AccountPresentationBoundary } from "./account-presentation-boundary";
import {
  accountCredentialInput,
  type AccountCredentialInput,
  type AccountCredentialReply,
} from "./account-credential-contract";
import {
  AccountCredentialRequestFailure,
  requestAccountCredential,
} from "./account-credential-request";

type CredentialDraft =
  | Extract<AccountCredentialInput, { kind: "reauthenticate" }>
  | Omit<Extract<AccountCredentialInput, { kind: "password" }>, "continuation">;

export type AccountCredentialView =
  | {
      state:
        "ready" | "working" | "blocked" | "interrupted" | "unknown" | "invalid" | "prepare_failed";
    }
  | { state: "reply"; reply: AccountCredentialReply };
/** Retained browser presentation only. Owns one reauthentication and, after its acknowledgment,
 * one explicit password attempt. Reservation never unlocks session/customer controls; hide/leave
 * clears secrets, cancels local work and prevents resumption/retry. No mount-time requests.
 */
export function createAccountCredentialController(
  enabled: boolean,
  boundary: AccountPresentationBoundary,
  deliver: (view: AccountCredentialView) => void,
  clearSecrets: () => void,
) {
  const available = enabled === true;
  let mounted = false,
    suspended = true,
    ownedReservation = false,
    terminal = false,
    nonceAcknowledged = false;
  let working = false,
    attempted = false,
    generation = 0;
  let pending: AbortController | undefined;
  let continuation: { nonce: string; expiresAt: number } | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const clearContinuation = () => {
    clearTimeout(expiryTimer);
    expiryTimer = undefined;
    continuation = undefined;
    nonceAcknowledged = false;
  };
  let view: AccountCredentialView = { state: "ready" };
  const publish = (next: AccountCredentialView) => {
    view = next;
    if (mounted) deliver(next);
  };
  const canStart = (kind: "reauthenticate" | "password") =>
    available &&
    mounted &&
    !suspended &&
    !working &&
    !terminal &&
    (!boundary.isLocked() || ownedReservation) &&
    (kind === "reauthenticate"
      ? !nonceAcknowledged
      : nonceAcknowledged && continuation !== undefined && continuation.expiresAt > Date.now());
  const withdrawContinuation = () => {
    clearContinuation();
    clearSecrets();
    terminal = true;
    if (view.state === "reply" && view.reply.state === "credential")
      publish({ state: "reply", reply: { ...view.reply, continuation: null } });
    else publish(view.state === "invalid" ? { state: "interrupted" } : view);
  };
  const cancel = () => {
    generation += 1;
    pending?.abort();
    pending = undefined;
    if (working) {
      terminal = true;
      publish({ state: attempted ? "unknown" : "interrupted" });
    }
    working = false;
  };
  return {
    available,
    canStart,
    activate() {
      mounted = true;
      clearSecrets();
      deliver(view);
    },
    deactivate() {
      mounted = false;
      cancel();
      if (ownedReservation) withdrawContinuation();
      else {
        clearContinuation();
        clearSecrets();
      }
    },
    suspend() {
      suspended = true;
      cancel();
      // Withdraw only the action nonce; retain acknowledged SQL/provider evidence.
      if (ownedReservation) withdrawContinuation();
      else clearSecrets();
    },
    resume() {
      suspended = false;
    },
    reserved() {
      clearSecrets();
      if (!ownedReservation) {
        terminal = true;
        cancel();
        clearContinuation();
        publish({ state: "blocked" });
      }
    },
    async start(input: CredentialDraft): Promise<void> {
      if (!canStart(input.kind)) {
        clearSecrets();
        return;
      }
      let command: Exclude<AccountCredentialInput, { kind: "recovery_password" }>;
      try {
        const parsed = accountCredentialInput.parse(
          input.kind === "password" ? { ...input, continuation: continuation?.nonce } : input,
        );
        if (parsed.kind === "recovery_password") throw new AccountCredentialRequestFailure(false);
        command = parsed;
      } catch {
        clearSecrets();
        publish({ state: "invalid" });
        return;
      }
      const actionExpiresAt = continuation?.expiresAt;
      clearSecrets();
      if (command.kind === "password") {
        clearContinuation();
        // Remove the retained copy before preparing the one password POST.
        if (view.state === "reply" && view.reply.state === "credential")
          view = { state: "reply", reply: { ...view.reply, continuation: null } };
      }
      if (!ownedReservation) {
        ownedReservation = true;
        if (!boundary.reserve("credentials")) {
          terminal = true;
          publish({ state: "blocked" });
          return;
        }
      }
      working = true;
      attempted = false;
      const current = ++generation,
        cancellation = new AbortController();
      pending = cancellation;
      const active = () =>
        mounted && !suspended && current === generation && !cancellation.signal.aborted;
      publish({ state: "working" });
      try {
        const reply = await requestAccountCredential(command, cancellation.signal, () => {
          if (
            !active() ||
            (command.kind === "password" &&
              (actionExpiresAt === undefined || actionExpiresAt <= Date.now()))
          )
            throw new AccountCredentialRequestFailure(false);
          attempted = true;
        });
        if (!active()) return;
        clearContinuation();
        // Only a validated, unexpired server continuation permits the separate password draft.
        if (
          command.kind === "reauthenticate" &&
          reply.state === "credential" &&
          reply.dispatch === "provider_acknowledged" &&
          reply.receipt === "recorded" &&
          reply.continuation !== null &&
          reply.continuation.expiresAt > Date.now()
        ) {
          continuation = { ...reply.continuation };
          nonceAcknowledged = true;
          expiryTimer = setTimeout(withdrawContinuation, continuation.expiresAt - Date.now());
        }
        terminal = !nonceAcknowledged;
        working = false;
        pending = undefined;
        publish({
          state: "reply",
          reply:
            reply.state === "credential" && !nonceAcknowledged
              ? { ...reply, continuation: null }
              : reply,
        });
      } catch (error) {
        if (active()) {
          terminal = true;
          clearContinuation();
          publish({
            state:
              error instanceof AccountCredentialRequestFailure && !error.attempted
                ? "prepare_failed"
                : "unknown",
          });
        }
      } finally {
        if (current === generation) {
          working = false;
          pending = undefined;
        }
      }
    },
  };
}
