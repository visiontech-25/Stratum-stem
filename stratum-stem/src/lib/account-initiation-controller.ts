import {
  acquireAccountCaptcha,
  type AccountCaptchaContainers,
  type AccountCaptchaLease,
} from "./account-captcha-challenge";
import {
  AccountInitiationFailed,
  prepareAccountInitiation,
  submitAccountInitiation,
  type AccountCredentials,
  type AccountInitiationFields,
  type AccountInitiation,
} from "./account-initiation-request";
import { loadAccountTurnstile, type AccountTurnstilePolicy } from "./account-turnstile-loader";
import { ACCOUNT_RECOVERY_MESSAGE } from "./account-recovery-contract";
import { ACCOUNT_RESEND_MESSAGE } from "./account-response-contract";

/** Public presentation values only. Never pass runtime configuration or credentials as page props. */
export type AccountInitiationAccess =
  | { readonly state: "disabled" }
  | {
      readonly state: "ready";
      readonly origins: { readonly appOrigin: string; readonly supabaseOrigin: string };
      readonly policy: Readonly<AccountTurnstilePolicy>;
    };

/** Copy only reviewed public fields; never retain the caller's objects or extra properties. */
function captureAccess(access: AccountInitiationAccess): AccountInitiationAccess {
  if (
    access.state !== "ready" ||
    access.policy.reviewed !== true ||
    typeof access.policy.nonce !== "string" ||
    !/^[A-Za-z0-9+/]{32}$/.test(access.policy.nonce) ||
    typeof access.origins.appOrigin !== "string" ||
    typeof access.origins.supabaseOrigin !== "string"
  ) {
    return Object.freeze({ state: "disabled" });
  }
  return Object.freeze({
    state: "ready",
    origins: Object.freeze({
      appOrigin: access.origins.appOrigin,
      supabaseOrigin: access.origins.supabaseOrigin,
    }),
    policy: Object.freeze({ reviewed: true, nonce: access.policy.nonce }),
  });
}

export type AccountInitiationView =
  | {
      state:
        | "ready"
        | "working"
        | "invalid"
        | "prepare_failed"
        | "interrupted"
        | "cleared"
        | "identity_verified"
        | "confirmation_requested"
        | "resend_requested"
        | "recovery_requested"
        | "denied"
        | "session_conflict"
        | "rate_limited"
        | "google_unavailable"
        | "google_denied"
        | "cleanup"
        | "unknown";
    }
  | { state: "provider_redirect"; url: string };

export const accountInitiationMessages: Record<AccountInitiationView["state"], string> = {
  ready:
    "Choose an explicit sign-in or email-confirmation action. Signing in does not create a customer account or accept terms.",
  working: "Preparing the security challenge and account request. Do not submit another request.",
  invalid:
    "Check the email address and the fields required for your chosen action. Sign-in and signup require a password; signup needs at least 12 characters. Confirmation requests and password recovery use email only. No account request was sent. Any password must be re-entered before a new sign-in or signup attempt.",
  prepare_failed:
    "The account request could not be prepared. No account POST was attempted. You may explicitly try again with a new challenge. Re-enter a password only for sign-in or signup.",
  interrupted:
    "Account preparation was interrupted before an account POST was attempted. No identity operation is confirmed. This control remains disabled; returning here does not retry preparation or the challenge.",
  cleared:
    "The earlier identity-operation display has been cleared. No current sign-in or provider destination is confirmed here. A submitted operation remains disabled and will not be repeated.",
  identity_verified:
    "Your Auth identity was verified. Customer onboarding, applicable terms and independent consent are still separate requirements.",
  confirmation_requested:
    "If signup can proceed, use the confirmation email in this browser within ten minutes. No customer account or terms acceptance has been created. Do not repeat this request.",
  resend_requested: `${ACCOUNT_RESEND_MESSAGE} Do not repeat this request.`,
  recovery_requested: `${ACCOUNT_RECOVERY_MESSAGE} Do not repeat this request.`,
  provider_redirect:
    "The provider destination was validated. Use the explicit link to continue to Google sign-in. No customer account or terms acceptance has been created.",
  session_conflict:
    "You may already be signed in here. Check your customer account, or sign out in Settings to start again.",
  rate_limited:
    "Too many sign-in attempts. Wait a few minutes before starting again. Google was not opened.",
  google_unavailable:
    "Google sign-in is temporarily unavailable on this site. Google was not opened. Try again later.",
  google_denied:
    "This site could not verify the Google sign-in request. Google was not opened. Reload this page for a fresh security check.",
  denied: "This account request was not accepted. It will not be automatically retried.",
  cleanup:
    "The provider acknowledged cleanup of this attempted sign-in. No customer onboarding or terms acceptance was completed. This request will not be retried.",
  unknown:
    "The account request outcome could not be established. Cancellation cannot undo a POST. Do not repeat this request or assume sign-in or cleanup succeeded.",
};

type Dependencies = {
  prepare: typeof prepareAccountInitiation;
  load: typeof loadAccountTurnstile;
  acquire: typeof acquireAccountCaptcha;
  submit: typeof submitAccountInitiation;
};
type Input = {
  readEmail: () => string;
  readCredentials: () => AccountCredentials;
  clearPassword: () => void;
  containers: () => AccountCaptchaContainers;
};
const dependencies: Dependencies = {
  prepare: prepareAccountInitiation,
  load: loadAccountTurnstile,
  acquire: acquireAccountCaptcha,
  submit: submitAccountInitiation,
};

/** No work on creation/mount. One controller coordinates all commands for this control. */
export function createAccountInitiationController(
  suppliedAccess: AccountInitiationAccess,
  deliver: (view: AccountInitiationView) => void,
  services: Dependencies = dependencies,
) {
  const access = captureAccess(suppliedAccess);
  let mounted = false;
  let generation = 0;
  let locked = false;
  let mutationAttempted = false;
  let suspended = false;
  let interrupted = false;
  let view: AccountInitiationView = { state: "ready" };
  let abort: AbortController | undefined;
  let lease: AccountCaptchaLease | undefined;
  const publish = (next: AccountInitiationView) => {
    view = next;
    if (mounted) deliver(next);
  };
  const clearSuccessfulDisplay = () => {
    if (view.state === "provider_redirect" || view.state === "identity_verified")
      publish({ state: "cleared" });
  };
  const interruptPending = () => {
    if (!abort) return;
    const cancellation = abort;
    const challenge = lease;
    abort = undefined;
    lease = undefined;
    generation += 1;
    locked = true;
    interrupted = true;
    cancellation.abort();
    try {
      challenge?.dispose();
    } catch {
      /* No reset, retry or provider details. */
    }
    publish({ state: mutationAttempted ? "unknown" : "interrupted" });
  };
  const canStart = () =>
    mounted && access.state === "ready" && !locked && !suspended && !interrupted;

  return {
    // Rendering and requests share this captured decision, independent of later prop changes.
    get available() {
      return access.state === "ready";
    },
    activate() {
      mounted = true;
      publish(view);
    },
    deactivate() {
      mounted = false;
      interruptPending();
      generation += 1;
      clearSuccessfulDisplay();
    },
    suspend() {
      suspended = true;
      interruptPending();
      clearSuccessfulDisplay();
    },
    // Visibility restoration never reopens interrupted/attempted operations or acquires a challenge.
    resume() {
      suspended = false;
    },
    canStart,
    // These gates own presentation only; following a setup/provider link grants no authority.
    canFollowAccount() {
      return (
        mounted &&
        access.state === "ready" &&
        !suspended &&
        !interrupted &&
        view.state === "identity_verified"
      );
    },
    canFollowProvider(destination: string) {
      return (
        mounted &&
        access.state === "ready" &&
        !suspended &&
        !interrupted &&
        view.state === "provider_redirect" &&
        view.url === destination
      );
    },
    async start(command: AccountInitiation, input: Input): Promise<void> {
      if (!canStart() || access.state !== "ready") return;
      locked = true; // Before reading fields, clearing the password, updating UI or awaiting anything.
      const current = ++generation;
      const cancellation = new AbortController();
      abort = cancellation;
      let credentials: AccountInitiationFields | undefined;
      let acquired: AccountCaptchaLease | undefined;
      const active = () => mounted && current === generation && !cancellation.signal.aborted;
      try {
        try {
          if (command === "resend" || command === "recover") {
            // A separate reader prevents accessing or retaining a password for email-only resend.
            credentials = { email: input.readEmail() };
          } else if (command === "password" || command === "signup") {
            const fields = input.readCredentials();
            credentials = {
              email: fields.email,
              password: fields.password,
              ...(command === "signup" && fields.fullName !== undefined
                ? { fullName: fields.fullName }
                : {}),
            };
          }
        } finally {
          input.clearPassword();
        }
        if (
          !["password", "signup", "resend", "recover", "google"].includes(command) ||
          (command !== "google" &&
            (!credentials ||
              typeof credentials.email !== "string" ||
              !credentials.email.trim() ||
              credentials.email.length > 320)) ||
          ((command === "password" || command === "signup") &&
            (!credentials ||
              typeof credentials.password !== "string" ||
              !credentials.password ||
              credentials.password.length > 1024 ||
              (command === "signup" && credentials.password.length < 12)))
        ) {
          if (active()) publish({ state: "invalid" });
          return;
        }
        if (!active()) return;
        publish({ state: "working" });
        const preparation = await services.prepare(cancellation.signal);
        if (!active()) return;
        const api = await services.load(access.policy, cancellation.signal);
        if (!active()) return;
        acquired = await services.acquire(
          command,
          preparation,
          input.containers(),
          api,
          cancellation.signal,
        );
        if (!active()) return;
        lease = acquired;
        const tokens = acquired.take(); // Single-use lease invalidates before tokens reach transport.
        if (!active()) return;
        const reply = await services.submit(
          command,
          preparation,
          credentials,
          tokens,
          access.origins,
          cancellation.signal,
          () => {
            mutationAttempted = true;
          },
        );
        // Even an unexpectedly missing transport marker must not reopen a completed submission.
        mutationAttempted = true;
        if (!active()) return;
        if (reply.state === "provider_redirect" && command === "google") publish(reply);
        else if (reply.state === "identity_verified" && command === "password")
          publish({ state: reply.state });
        else if (reply.state === "confirmation_requested" && command === "signup")
          publish({ state: reply.state });
        else if (reply.state === "confirmation_requested" && command === "resend")
          publish({ state: "resend_requested" });
        else if (reply.state === "recovery_requested" && command === "recover")
          publish({ state: "recovery_requested" });
        else if (reply.state === "session_conflict") publish({ state: reply.state });
        else if (
          command === "google" &&
          (reply.state === "rate_limited" ||
            reply.state === "google_unavailable" ||
            reply.state === "google_denied")
        )
          publish({ state: reply.state });
        else if (reply.state === "denied") publish({ state: "denied" });
        else if (reply.state === "cleanup")
          publish({ state: reply.provider === "provider_acknowledged" ? "cleanup" : "unknown" });
        else publish({ state: "unknown" });
      } catch (error) {
        if (error instanceof AccountInitiationFailed && error.mutationAttempted)
          mutationAttempted = true;
        if (active()) publish({ state: mutationAttempted ? "unknown" : "prepare_failed" });
      } finally {
        credentials = undefined; // Release our reference; JavaScript cannot guarantee secret-memory erasure.
        try {
          acquired?.dispose();
        } catch {
          /* Cleanup cannot authorize retry or establish rollback. */
        }
        if (current === generation) {
          lease = undefined;
          abort = undefined;
          if (!mutationAttempted) locked = false;
        }
      }
    },
  };
}
