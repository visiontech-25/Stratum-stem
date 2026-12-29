import {
  ACCOUNT_TURNSTILE_SCRIPT,
  AccountCaptchaUnavailable,
  accountTurnstileApi,
  type AccountTurnstileApi,
} from "./account-turnstile-contract";

export type AccountTurnstilePolicy = { reviewed: boolean; nonce: string };
type Loader = (policy: AccountTurnstilePolicy, signal: AbortSignal) => Promise<AccountTurnstileApi>;

/** One loader per document. Only an explicit caller may start it; failure is latched, never retried. */
export function createAccountTurnstileLoader(document: Document, readApi: () => unknown): Loader {
  let pending: Promise<AccountTurnstileApi> | undefined;
  let nonce: string | undefined;
  return async (policy, signal) => {
    if (signal.aborted || policy.reviewed !== true || !/^[A-Za-z0-9+/]{32}$/.test(policy.nonce))
      throw new AccountCaptchaUnavailable();
    if (nonce !== undefined && nonce !== policy.nonce) throw new AccountCaptchaUnavailable();
    if (!pending) {
      nonce = policy.nonce;
      pending = new Promise<AccountTurnstileApi>((resolve, reject) => {
        let script: HTMLScriptElement | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let settled = false;
        const finish = (api?: AccountTurnstileApi) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          script?.removeEventListener("load", loaded);
          script?.removeEventListener("error", failed);
          if (api) resolve(api);
          else {
            script?.remove();
            reject(new AccountCaptchaUnavailable());
          }
        };
        const failed = () => finish();
        const loaded = () => {
          if (settled) return;
          try {
            const api = accountTurnstileApi(readApi());
            api.ready(() => finish(api));
          } catch {
            finish();
          }
        };
        try {
          // Never adopt a pre-existing global/script owned by some other integration.
          if (
            readApi() !== undefined ||
            document.querySelector(
              'script[data-account-turnstile-loader], script[src^="https://challenges.cloudflare.com/turnstile/"]',
            )
          )
            throw new AccountCaptchaUnavailable();
          script = document.createElement("script");
          script.src = ACCOUNT_TURNSTILE_SCRIPT;
          // Turnstile rejects ready() with async/defer, even after the load event.
          // Dynamic scripts default to async; this one is inserted only on user action.
          script.async = false;
          script.defer = false;
          script.nonce = policy.nonce;
          script.referrerPolicy = "no-referrer";
          script.setAttribute("data-account-turnstile-loader", "explicit");
          script.addEventListener("load", loaded);
          script.addEventListener("error", failed);
          timer = setTimeout(failed, 8_000);
          document.head.append(script);
        } catch {
          finish();
        }
      });
    }
    const loading = pending;
    // Cancelling one control must not cancel another control's shared script load.
    // Removing a script or aborting a wait cannot undo third-party code already evaluated.
    return new Promise<AccountTurnstileApi>((resolve, reject) => {
      let settled = false;
      const finish = (api?: AccountTurnstileApi) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", aborted);
        if (api) resolve(api);
        else reject(new AccountCaptchaUnavailable());
      };
      const aborted = () => finish();
      signal.addEventListener("abort", aborted, { once: true });
      void loading.then(
        (api) => finish(signal.aborted ? undefined : api),
        () => finish(),
      );
      if (signal.aborted) finish();
    });
  };
}

const loaders = new WeakMap<Document, Loader>();

/** Explicit invocation only. No script/global/browser access occurs at module evaluation. */
export async function loadAccountTurnstile(
  policy: AccountTurnstilePolicy,
  signal: AbortSignal,
): Promise<AccountTurnstileApi> {
  if (
    signal.aborted ||
    policy.reviewed !== true ||
    typeof window === "undefined" ||
    typeof document === "undefined"
  )
    throw new AccountCaptchaUnavailable();
  let loader = loaders.get(document);
  if (!loader) {
    const browser = window as unknown as { turnstile?: unknown };
    loader = createAccountTurnstileLoader(document, () => browser.turnstile);
    loaders.set(document, loader);
  }
  return loader(policy, signal);
}
