/** Private-console Supabase Auth setup for the existing intended owner; no role or legal changes. */
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { completeOwnerCaptcha } from "./owner-captcha.mjs";

const projectUrl = "https://ualwfecuokvnwpshfudl.supabase.co";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** An operator-facing setup failure with a fixed explanation, excluding raw provider errors and credentials. */
export class SetupError extends Error {}
class CaptchaRequiredError extends SetupError {}

const providerAdvice = new Map([
  [
    "captcha_failed",
    "Supabase requires a fresh browser security check for this sign-in.",
  ],
  [
    "email_provider_disabled",
    "Email/password sign-in is disabled in this project's Supabase Auth provider settings.",
  ],
  [
    "invalid_credentials",
    "Supabase rejected the email/password. Use the password saved earlier and this project's publishable key.",
  ],
  [
    "over_request_rate_limit",
    "Supabase's request limit was reached. Wait before trying again.",
  ],
]);

function requireSetup(condition, message) {
  if (!condition) throw new SetupError(message);
}

async function checked(operation, message) {
  let response;
  try {
    response = await operation();
  } catch {
    throw new SetupError(message);
  }
  if (response?.error) {
    const advice = providerAdvice.get(response.error.code);
    if (response.error.code === "captcha_failed")
      throw new CaptchaRequiredError(`${message} ${advice}`);
    throw new SetupError(advice ? `${message} ${advice}` : message);
  }
  requireSetup(response && response.data, message);
  return response.data;
}

/**
 * Verify the intended existing identity and its own TOTP factor using the installed Supabase SDK.
 * @param {{OWNER_ID:string,OWNER_EMAIL:string}} expected Trusted operator pins, separate from login input.
 * @param {object} auth Supabase Auth client with in-memory sessions; caller owns session cleanup.
 * @param {{email:string,password:string}} credentials The intended email and privately entered password.
 * @param {{ask:function,notice:function,enrollment:function,openBrowser?:function}} ui Private local console callbacks:
 * ask(label, hidden) returns a string; enrollment receives a manual Base32 secret for local display only.
 * openBrowser receives only the local challenge URL. If Supabase requires CAPTCHA, obtain a genuine
 * Turnstile token there and submit it once; no automatic retry follows another rejected request.
 * @returns {Promise<{userId:string,sessionId:string,factorId:string}>} IDs from the current verified AAL2 session.
 * @throws {Error} Safe setup errors for login/identity/factor/claims failures or cancellation. Two code
 * failures stop setup. A newly created unverified factor is removed on failure; existing factors remain.
 * Never creates an Auth identity, grants owner permissions, records legal assent or persists credentials.
 */
export async function verifyOwnerTotp(expected, auth, credentials, ui) {
  const { OWNER_ID: ownerId, OWNER_EMAIL: ownerEmail } = expected;
  requireSetup(
    typeof ownerId === "string" &&
      uuid.test(ownerId) &&
      typeof ownerEmail === "string" &&
      /^[^\s@]+@[^\s@]+$/.test(ownerEmail),
    "Check private owner identity settings.",
  );
  function requireOwner(user) {
    requireSetup(
      user?.id === ownerId &&
        user.email?.toLowerCase() === ownerEmail &&
        Number.isFinite(Date.parse(user.email_confirmed_at)) &&
        Date.parse(user.email_confirmed_at) <= Date.now(),
      "The live verified identity does not match the intended application account.",
    );
  }
  requireSetup(
    credentials.email?.trim().toLowerCase() === ownerEmail &&
      typeof credentials.password === "string" &&
      credentials.password.length > 0 &&
      credentials.password.length <= 4096,
    "Enter the existing intended application account's email and password.",
  );
  const signIn = (captchaToken) =>
    checked(
      () =>
        auth.signInWithPassword({
          email: ownerEmail,
          password: credentials.password,
          ...(captchaToken ? { options: { captchaToken } } : {}),
        }),
      "Application sign-in failed.",
    );
  try {
    await signIn();
  } catch (error) {
    if (
      !(error instanceof CaptchaRequiredError) ||
      typeof ui.openBrowser !== "function"
    )
      throw error;
    ui.notice(
      "Supabase needs a browser security check. Your saved password will be used unchanged.",
    );
    const siteKey = await ui.ask(
      "Cloudflare Turnstile PUBLIC site key (widget settings; not its secret key)",
      false,
    );
    let captchaToken;
    try {
      captchaToken = await completeOwnerCaptcha({
        siteKey,
        openBrowser: ui.openBrowser,
      });
    } catch {
      throw new SetupError(
        "Browser verification did not complete. Check the public Turnstile site key and allow 127.0.0.1 in that widget's hostname settings. No further sign-in attempt was sent.",
      );
    }
    await signIn(captchaToken);
  }
  requireOwner(
    (await checked(() => auth.getUser(), "Live identity verification failed."))
      .user,
  );
  const initial = (
    await checked(() => auth.getClaims(), "Signed session verification failed.")
  ).claims;
  requireSetup(
    initial?.sub === ownerId &&
      initial.iss === `${projectUrl}/auth/v1` &&
      uuid.test(initial.session_id ?? ""),
    "Signed session identity verification failed.",
  );
  const factors = await checked(
    () => auth.mfa.listFactors(),
    "Authenticator lookup failed.",
  );
  requireSetup(
    Array.isArray(factors.totp),
    "Authenticator lookup returned an invalid result.",
  );
  const verified = factors.totp.filter(
    (factor) =>
      factor.status === "verified" &&
      factor.factor_type === "totp" &&
      uuid.test(factor.id),
  );
  let factorId,
    createdFactorId,
    factorVerified = false;
  try {
    if (verified.length) {
      let index = 0;
      if (verified.length > 1) {
        const answer = await ui.ask(
          `Choose your application authenticator (1 to ${verified.length})`,
          false,
        );
        requireSetup(
          /^[1-9][0-9]*$/.test(answer) && Number(answer) <= verified.length,
          "Choose one of the listed application authenticator numbers.",
        );
        index = Number(answer) - 1;
      }
      factorId = verified[index].id;
      ui.notice(
        "Using an existing verified authenticator for this application identity.",
      );
    } else {
      ui.notice(
        "This application identity has no verified TOTP factor. Supabase dashboard MFA is separate.",
      );
      requireSetup(
        (await ui.ask(
          "Type ENROLL to add a Stratum account to your authenticator, or close this window",
          false,
        )) === "ENROLL",
        "Authenticator enrollment cancelled.",
      );
      const factor = await checked(
        () =>
          auth.mfa.enroll({
            factorType: "totp",
            friendlyName: "Stratum owner setup",
            issuer: "Stratum",
          }),
        "Authenticator enrollment failed. Existing factors were preserved.",
      );
      requireSetup(
        uuid.test(factor.id ?? ""),
        "Authenticator enrollment returned an invalid factor.",
      );
      factorId = createdFactorId = factor.id;
      requireSetup(
        /^[A-Z2-7]{16,128}$/.test(factor.totp?.secret ?? ""),
        "Authenticator enrollment returned an invalid setup key.",
      );
      await ui.enrollment(factor.totp.secret);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const code = await ui.ask(
        "Current six-digit code for your Stratum application account",
        true,
      );
      if (/^[0-9]{6}$/.test(code)) {
        try {
          await checked(
            () => auth.mfa.challengeAndVerify({ factorId, code }),
            "Authenticator code verification failed.",
          );
          factorVerified = true;
          break;
        } catch (error) {
          if (!(error instanceof SetupError)) throw error;
        }
      }
      if (attempt === 0)
        ui.notice(
          "Code not verified. Check the Stratum entry and phone time, then try one fresh code.",
        );
    }
    requireSetup(factorVerified, "Two code attempts failed; setup stopped.");
    requireOwner(
      (
        await checked(
          () => auth.getUser(),
          "Live identity verification after MFA failed.",
        )
      ).user,
    );
    const currentFactors = await checked(
      () => auth.mfa.listFactors(),
      "Verified-factor lookup failed.",
    );
    requireSetup(
      currentFactors.totp?.some(
        (factor) =>
          factor.id === factorId &&
          factor.status === "verified" &&
          factor.factor_type === "totp",
      ),
      "The selected application factor is not verified.",
    );
    const claims = (
      await checked(() => auth.getClaims(), "Signed AAL2 verification failed.")
    ).claims;
    const assurance = await checked(
      () => auth.mfa.getAuthenticatorAssuranceLevel(),
      "MFA assurance verification failed.",
    );
    requireSetup(
      claims?.sub === ownerId &&
        claims.iss === `${projectUrl}/auth/v1` &&
        claims.aal === "aal2" &&
        claims.session_id === initial.session_id &&
        Number.isSafeInteger(claims.exp) &&
        claims.exp * 1000 > Date.now() &&
        assurance.currentLevel === "aal2",
      "A current signed AAL2 session for the same identity and session was not established.",
    );
    return { userId: ownerId, sessionId: claims.session_id, factorId };
  } catch (error) {
    if (createdFactorId && !factorVerified) {
      try {
        // A verification timeout can occur after the server has already verified the factor.
        const current = await checked(
          () => auth.mfa.listFactors(),
          "Cleanup factor lookup failed.",
        );
        requireSetup(
          Array.isArray(current.all),
          "Cleanup factor lookup failed.",
        );
        const unfinished = current.all.find(
          (factor) => factor.id === createdFactorId,
        );
        if (unfinished?.status === "unverified")
          await checked(
            () => auth.mfa.unenroll({ factorId: createdFactorId }),
            "Unverified-factor cleanup failed.",
          );
      } catch {
        ui.notice(
          "An unfinished factor may remain. Review your application account's MFA factors before retrying.",
        );
      }
    }
    throw error;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  let auth, input;
  const emit = (event) => process.stdout.write(JSON.stringify(event) + "\n");
  try {
    requireSetup(
      process.argv.length === 3 && process.argv[2] === "--private-console",
      "Start this tool with tools/setup-owner-auth.ps1 in your private PowerShell window.",
    );
    const expected = parseEnv(
      readFileSync(new URL("./.env.owner.local", import.meta.url), "utf8"),
    );
    const require = createRequire(
      fileURLToPath(new URL("../stratum/package.json", import.meta.url)),
    );
    const { createClient } = require("@supabase/supabase-js");
    input = createInterface({ input: process.stdin, crlfDelay: Infinity });
    const answers = input[Symbol.asyncIterator]();
    const ask = async (label, hidden) => {
      emit({ kind: "ask", label, hidden });
      const answer = await answers.next();
      requireSetup(
        !answer.done && answer.value.length <= 16384,
        "Private input ended or exceeded the supported length.",
      );
      let parsed;
      try {
        parsed = JSON.parse(answer.value);
      } catch {
        throw new SetupError("Private input was invalid.");
      }
      requireSetup(
        typeof parsed.value === "string",
        "Private input was invalid.",
      );
      return parsed.value;
    };
    const key = await ask(
      "Supabase project publishable key (from Project Settings / API Keys)",
      true,
    );
    requireSetup(
      /^sb_publishable_[A-Za-z0-9_-]{16,256}$/.test(key),
      "Use this project's sb_publishable_ key; secret and service-role keys are not accepted.",
    );
    auth = createClient(projectUrl, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        fetch: (url, options = {}) =>
          fetch(url, {
            ...options,
            signal: options.signal
              ? AbortSignal.any([options.signal, AbortSignal.timeout(20000)])
              : AbortSignal.timeout(20000),
          }),
      },
    }).auth;
    const email = await ask(
      "Existing Stratum application account email",
      false,
    );
    const password = await ask(
      "Existing Stratum application password (dashboard/social-login passwords may differ)",
      true,
    );
    await verifyOwnerTotp(
      expected,
      auth,
      { email, password },
      {
        ask,
        openBrowser: (url) => emit({ kind: "browser", url }),
        notice: (message) => emit({ kind: "notice", message }),
        enrollment: async (secret) => {
          emit({ kind: "enrollment", secret });
          requireSetup(
            (await ask(
              "After saving the Stratum entry in your authenticator, type READY",
              false,
            )) === "READY",
            "Authenticator setup cancelled.",
          );
        },
      },
    );
    emit({
      kind: "notice",
      message:
        "Your application authenticator is verified. Account membership and owner permissions were unchanged.",
    });
  } catch (error) {
    emit({
      kind: "notice",
      message:
        error instanceof SetupError
          ? error.message
          : "Private Auth setup failed; provider details withheld.",
    });
    process.exitCode = 1;
  } finally {
    if (auth) {
      try {
        const result = await auth.signOut({ scope: "local" });
        requireSetup(result && !result.error, "Local session cleanup failed.");
      } catch {
        emit({
          kind: "notice",
          message:
            "Session revocation could not be confirmed; credentials were not saved. Other sessions were preserved.",
        });
        process.exitCode = 1;
      }
    }
    input?.close();
    emit({ kind: "done", success: !process.exitCode });
  }
}
