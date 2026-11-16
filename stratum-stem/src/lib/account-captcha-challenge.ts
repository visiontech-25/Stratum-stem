import type {
  AccountCaptchaTokens,
  AccountInitiation,
  AccountPreparation,
} from "./account-initiation-request";
import { validateAccountPreparation } from "./account-response-contract";
import {
  AccountCaptchaUnavailable,
  accountTurnstileApi,
  type AccountTurnstileApi,
  type AccountTurnstileOptions,
} from "./account-turnstile-contract";

export type AccountCaptchaContainers = { application?: HTMLElement; hosted?: HTMLElement };
export type AccountCaptchaLease = { take: () => AccountCaptchaTokens; dispose: () => void };
type Consumer = keyof AccountCaptchaTokens;
const TOKEN_AGE = 240_000; // Conservatively shorter than the provider's 300-second validity.
const occupiedContainers = new WeakSet<HTMLElement>();

/** Explicit one-shot challenge. No POST, navigation, hidden fields, storage or automatic reset/retry. */
export function acquireAccountCaptcha(
  command: AccountInitiation,
  preparation: AccountPreparation,
  containers: AccountCaptchaContainers,
  suppliedApi: AccountTurnstileApi,
  signal: AbortSignal,
): Promise<AccountCaptchaLease> {
  return new Promise((resolve, reject) => {
    const widgets = new Set<string>();
    const ownedContainers: HTMLElement[] = [];
    const tokens: AccountCaptchaTokens = {};
    let cleanupUncertain = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let firstIssued: number | undefined;
    let valid = true;
    let ready = false;
    let executed = false;
    let api: AccountTurnstileApi;
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", failed);
      delete tokens.application;
      delete tokens.hosted;
      // Removal, not reset: reset may start another provider challenge. Never retry in cleanup.
      for (const widget of widgets) {
        try {
          api.remove(widget);
        } catch {
          cleanupUncertain = true;
        }
      }
      widgets.clear();
      // An unacknowledged removal/render may leave provider work in this container.
      // Keep it unavailable for this document rather than starting another challenge there.
      if (!cleanupUncertain)
        for (const container of ownedContainers) occupiedContainers.delete(container);
    };
    const failed = () => {
      if (!valid) return;
      valid = false;
      cleanup();
      reject(new AccountCaptchaUnavailable()); // After resolution, the lease remains invalidated.
    };
    const dispose = () => {
      if (valid) {
        valid = false;
        cleanup();
      }
    };
    try {
      if (
        signal.aborted ||
        !["password", "signup", "resend", "recover", "google"].includes(command)
      )
        throw new AccountCaptchaUnavailable();
      const setup = validateAccountPreparation(200, preparation);
      api = accountTurnstileApi(suppliedApi);
      const consumers: Consumer[] =
        command === "signup" || command === "resend" || command === "recover"
          ? ["application", "hosted"]
          : command === "password"
            ? ["hosted"]
            : ["application"];
      if (Object.keys(containers).length !== consumers.length)
        throw new AccountCaptchaUnavailable();
      const selected = consumers.map((consumer) => {
        const container = containers[consumer];
        if (
          !container ||
          !container.isConnected ||
          !/^[A-Za-z][A-Za-z0-9_-]{0,127}$/.test(container.id) ||
          container.ownerDocument.getElementById(container.id) !== container ||
          container.childNodes.length !== 0 ||
          occupiedContainers.has(container)
        )
          throw new AccountCaptchaUnavailable();
        return container;
      });
      const selectors = selected.map((container) => `#${container.id}`);
      if (
        new Set(selectors).size !== selectors.length ||
        selected.some((container) => container.ownerDocument !== selected[0].ownerDocument)
      )
        throw new AccountCaptchaUnavailable();
      for (const container of selected) {
        occupiedContainers.add(container);
        ownedContainers.push(container);
      }
      const complete = () => {
        if (!valid || ready || !executed || consumers.some((consumer) => !tokens[consumer])) return;
        if (tokens.application !== undefined && tokens.application === tokens.hosted) {
          failed();
          return;
        }
        ready = true;
        clearTimeout(timer);
        timer = setTimeout(failed, Math.max(0, TOKEN_AGE - (Date.now() - firstIssued!)));
        resolve({
          take() {
            if (
              !valid ||
              signal.aborted ||
              firstIssued === undefined ||
              Date.now() - firstIssued >= TOKEN_AGE
            ) {
              failed();
              throw new AccountCaptchaUnavailable();
            }
            const result = { ...tokens };
            dispose(); // Single take invalidates the lease before tokens leave this controller.
            return result;
          },
          dispose,
        });
      };
      signal.addEventListener("abort", failed, { once: true });
      timer = setTimeout(failed, 120_000);
      const entries: { selector: string; start: () => void }[] = [];
      consumers.forEach((consumer, index) => {
        if (!valid) return;
        let running = false;
        const options: AccountTurnstileOptions = {
          sitekey: setup.captchaSiteKey,
          action: `account_${command}`,
          cData: setup.captchaBinding,
          execution: "execute",
          appearance: "execute",
          retry: "never",
          "refresh-expired": "never",
          "refresh-timeout": "never",
          "response-field": false,
          callback(value) {
            if (!valid) return;
            if (
              !running ||
              tokens[consumer] !== undefined ||
              typeof value !== "string" ||
              !/^[A-Za-z0-9_.-]{1,2048}$/.test(value)
            ) {
              failed();
              return;
            }
            firstIssued ??= Date.now();
            tokens[consumer] = value;
            complete();
          },
          "error-callback": () => {
            failed();
            return true;
          }, // Suppress provider-code console logging.
          "expired-callback": failed,
          "timeout-callback": failed,
        };
        let widget: string;
        try {
          widget = api.render(selectors[index], options);
        } catch {
          cleanupUncertain = true;
          throw new AccountCaptchaUnavailable();
        }
        if (typeof widget !== "string" || !widget || widget.length > 256 || widgets.has(widget)) {
          cleanupUncertain = true;
          throw new AccountCaptchaUnavailable();
        }
        widgets.add(widget);
        if (!valid) {
          cleanup();
          return;
        } // Covers a synchronous callback during render.
        entries.push({
          selector: selectors[index],
          start: () => {
            running = true;
          },
        });
      });
      for (const entry of entries) {
        if (!valid) break;
        entry.start();
        api.execute(entry.selector);
      }
      executed = true;
      if (signal.aborted) failed();
      complete();
    } catch {
      failed();
    }
  });
}
