import {
  validateCustomerAccountPublication,
  validateCustomerHistoryPublication,
  validateCustomerThreadPublication,
  validateCustomerRightsDeliveryPublication,
  type CustomerRightsDelivery,
  type CustomerAccount,
  type CustomerHistory,
  type CustomerThread,
  type CustomerCommand,
  type CustomerPublicReply,
} from "./customer-contract";
import { CustomerRequestFailed, requestCustomerOperation } from "./customer-request";

type Result = Exclude<CustomerPublicReply, CustomerAccount>;
export type CustomerView =
  | CustomerAccount
  | Result
  | {
      state:
        | "ready"
        | "cleared"
        | "expired"
        | "prepare_failed"
        | "validation_failed"
        | "unavailable"
        | "signing_out";
    }
  | { state: "working"; operation: CustomerCommand["kind"] };

/** Explicit reads/mutations. Cancellation discards presentation, never claims rollback. */
export function createCustomerController(
  enabled: boolean,
  deliver: (view: CustomerView) => void,
  clearPrivate: () => void,
  request: typeof requestCustomerOperation = requestCustomerOperation,
) {
  let mounted = false;
  let suspended = true;
  let securityLocked = false;
  let revocationStarted = false;
  let mutationUncertain = false;
  let generation = 0;
  let snapshot: CustomerAccount | undefined;
  let historyPage: CustomerHistory | undefined;
  let threadPage: CustomerThread | undefined;
  let deliveryPage: CustomerRightsDelivery | undefined;
  let retained: CustomerView = { state: "ready" };
  let pending:
    { cancellation: AbortController; command: CustomerCommand; attempted: boolean } | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const publish = (view: CustomerView) => {
    retained = view;
    if (mounted) deliver(view);
  };
  function cancel() {
    generation += 1;
    const interrupted = pending;
    pending = undefined;
    if (interrupted?.attempted && interrupted.command.kind !== "read") {
      mutationUncertain = true;
      retained = { state: "unknown", operation: interrupted.command.kind };
    }
    interrupted?.cancellation.abort();
    clearTimeout(expiryTimer);
    expiryTimer = undefined;
    snapshot = undefined;
    historyPage = undefined;
    threadPage = undefined;
    deliveryPage = undefined;
    clearPrivate();
  }
  function clear() {
    cancel();
    if (
      ["account", "history", "thread", "rights_delivery", "working", "ready"].includes(
        retained.state,
      )
    )
      retained = { state: "cleared" };
    if (mounted) deliver(retained);
  }
  const canStart = (kind: CustomerCommand["kind"]) =>
    enabled &&
    mounted &&
    !suspended &&
    !pending &&
    !securityLocked &&
    !revocationStarted &&
    (kind === "read" || !mutationUncertain);
  const hasFreshSnapshot = () =>
    !!snapshot && snapshot.expiresAt > Date.now() && !securityLocked && !suspended;
  function armExpiry(
    account: CustomerAccount | CustomerHistory | CustomerThread | CustomerRightsDelivery,
    current: number,
  ) {
    const expire = () => {
      if (
        !mounted ||
        generation !== current ||
        (account.state === "account"
          ? snapshot !== account
          : account.state === "history"
            ? historyPage !== account
            : account.state === "thread"
              ? threadPage !== account
              : deliveryPage !== account)
      )
        return;
      const remaining = account.expiresAt - Date.now();
      if (remaining <= 0) {
        cancel();
        publish({ state: "expired" });
      } else expiryTimer = setTimeout(expire, Math.min(remaining, 2_147_483_647));
    };
    expire();
  }
  async function execute(command: CustomerCommand): Promise<void> {
    cancel();
    const current = generation;
    const work = { cancellation: new AbortController(), command, attempted: false };
    pending = work;
    const active = () =>
      mounted && !suspended && generation === current && !work.cancellation.signal.aborted;
    publish({ state: "working", operation: command.kind });
    try {
      const reply = await request(command, work.cancellation.signal, () => {
        work.attempted = true;
      });
      if (!active()) return;
      if (reply.state === "account") {
        const account = validateCustomerAccountPublication(reply);
        snapshot = account;
        publish(account);
        armExpiry(account, current);
      } else if (reply.state === "history") {
        const page = validateCustomerHistoryPublication(reply);
        historyPage = page;
        publish(page);
        armExpiry(page, current);
      } else if (reply.state === "thread") {
        const page = validateCustomerThreadPublication(reply);
        threadPage = page;
        publish(page);
        armExpiry(page, current);
      } else if (reply.state === "rights_delivery") {
        const page = validateCustomerRightsDeliveryPublication(reply);
        deliveryPage = page;
        publish(page);
        armExpiry(page, current);
      } else {
        if (reply.state === "unknown") mutationUncertain = true;
        publish(reply);
      }
    } catch (error) {
      if (!active()) return;
      if (
        command.kind !== "read" &&
        (work.attempted || (error instanceof CustomerRequestFailed && error.requestAttempted))
      ) {
        mutationUncertain = true;
        publish({ state: "unknown", operation: command.kind });
      } else
        publish({
          state:
            error instanceof CustomerRequestFailed && error.validation
              ? "validation_failed"
              : error instanceof CustomerRequestFailed && !error.requestAttempted
                ? "prepare_failed"
                : "unavailable",
        });
    } finally {
      if (generation === current) pending = undefined;
    }
  }
  return {
    available: enabled,
    canStart,
    mutationBlocked: () => mutationUncertain,
    hasFreshSnapshot,
    activate() {
      mounted = true;
      clearPrivate();
      deliver(retained);
    },
    deactivate() {
      mounted = false;
      suspended = true;
      clear();
    },
    suspend() {
      suspended = true;
      clear();
    },
    resume() {
      suspended = false;
    },
    beginSignOut() {
      securityLocked = true;
      clear();
      if (retained.state !== "unknown") publish({ state: "signing_out" });
    },
    async start(command: CustomerCommand): Promise<void> {
      if (command.kind === "revoke_all" || !canStart(command.kind)) return;
      if (
        command.kind === "read" &&
        command.history?.after &&
        (!historyPage ||
          historyPage.expiresAt <= Date.now() ||
          historyPage.scope !== command.history.scope ||
          historyPage.next !== command.history.after)
      ) {
        clear();
        publish({ state: "expired" });
        return;
      }
      if (
        command.kind === "read" &&
        command.rightsDelivery?.after &&
        (!deliveryPage ||
          deliveryPage.expiresAt <= Date.now() ||
          deliveryPage.id !== command.rightsDelivery.id ||
          deliveryPage.next !== command.rightsDelivery.after)
      ) {
        clear();
        publish({ state: "expired" });
        return;
      }
      if (
        command.kind === "read" &&
        command.thread?.after &&
        (!threadPage ||
          threadPage.expiresAt <= Date.now() ||
          threadPage.id !== command.thread.id ||
          threadPage.next !== command.thread.after)
      ) {
        clear();
        publish({ state: "expired" });
        return;
      }
      if (
        command.kind === "support" && command.id
          ? !threadPage ||
            threadPage.expiresAt <= Date.now() ||
            threadPage.id !== command.id ||
            threadPage.version !== command.version ||
            threadPage.status === "resolved" ||
            threadPage.redactedAt !== null
          : command.kind !== "read" && !hasFreshSnapshot()
      ) {
        clear();
        publish({ state: "expired" });
        return;
      }
      await execute(command);
    },
    async revokeAll(
      command: Extract<CustomerCommand, { kind: "revoke_all" }>,
      reserve: () => boolean,
    ): Promise<void> {
      if (!canStart("revoke_all")) return;
      revocationStarted = true;
      // Reservation synchronously clears all panels, including this controller.
      if (!reserve()) {
        this.beginSignOut();
        return;
      }
      securityLocked = true;
      await execute(command);
    },
  };
}
