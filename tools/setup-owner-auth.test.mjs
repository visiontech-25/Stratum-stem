import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyOwnerTotp as verifyPinnedOwner } from "./setup-owner-auth.mjs";

const owner = {
  id: "00000000-0000-4000-8000-000000000003",
  email: "operator@example.invalid",
  email_confirmed_at: "2026-01-01T00:00:00Z",
};
const verifyOwnerTotp = verifyPinnedOwner.bind(null, {
  OWNER_ID: owner.id,
  OWNER_EMAIL: owner.email,
});
const sessionId = "00000000-0000-4000-8000-000000000001";
const factorId = "00000000-0000-4000-8000-000000000002";
const credentials = { email: owner.email, password: "synthetic-password" };

function fixture(enrolled = true) {
  const calls = [],
    messages = [];
  let verified = enrolled,
    exists = enrolled,
    claimsCalls = 0;
  const factor = () => ({
    id: factorId,
    factor_type: "totp",
    status: verified ? "verified" : "unverified",
  });
  const data = (value) => ({ data: value, error: null });
  const auth = {
    signInWithPassword: async (params) => {
      calls.push(["login", params]);
      return data({ user: owner });
    },
    getUser: async () => data({ user: owner }),
    getClaims: async () =>
      data({
        claims: {
          sub: owner.id,
          iss: "https://ualwfecuokvnwpshfudl.supabase.co/auth/v1",
          session_id: sessionId,
          aal: claimsCalls++ ? "aal2" : "aal1",
          exp: Math.floor(Date.now() / 1000) + 300,
        },
      }),
    mfa: {
      listFactors: async () =>
        data({
          all: exists ? [factor()] : [],
          totp: verified ? [factor()] : [],
        }),
      enroll: async (params) => {
        calls.push(["enroll", params]);
        exists = true;
        return data({
          id: factorId,
          totp: { secret: "ABCDEFGHIJKLMNOPQRSTUVWX234567AB" },
        });
      },
      challengeAndVerify: async (params) => {
        calls.push(["verify", params]);
        verified = true;
        return data({});
      },
      unenroll: async (params) => {
        calls.push(["unenroll", params]);
        exists = false;
        return data({});
      },
      getAuthenticatorAssuranceLevel: async () =>
        data({ currentLevel: "aal2" }),
    },
  };
  const ui = {
    ask: async (label) =>
      label.startsWith("Type ENROLL") ? "ENROLL" : "123456",
    notice: (message) => messages.push(message),
    enrollment: async (secret) => {
      calls.push(["display-enrollment", secret]);
    },
  };
  return {
    auth,
    ui,
    calls,
    messages,
    markVerified: () => {
      verified = true;
    },
  };
}

test("reuses an existing application TOTP factor and proves current signed AAL2 on the same session", async () => {
  const f = fixture();
  assert.deepEqual(await verifyOwnerTotp(f.auth, credentials, f.ui), {
    userId: owner.id,
    sessionId,
    factorId,
  });
  assert.equal(f.calls.filter(([name]) => name === "enroll").length, 0);
  assert.deepEqual(f.calls.find(([name]) => name === "verify")[1], {
    factorId,
    code: "123456",
  });
});

test("enrolls only after explicit local consent and shows the manual key only through the private UI", async () => {
  const f = fixture(false);
  await verifyOwnerTotp(f.auth, credentials, f.ui);
  assert.deepEqual(f.calls.find(([name]) => name === "enroll")[1], {
    factorType: "totp",
    friendlyName: "Stratum owner setup",
    issuer: "Stratum",
  });
  assert.equal(
    f.calls.filter(([name]) => name === "display-enrollment").length,
    1,
  );
  assert.ok(
    f.messages.every((message) => !message.includes("ABCDEFGHIJKLMNOP")),
  );
  assert.equal(f.calls.filter(([name]) => name === "unenroll").length, 0);
});

test("rejects a different live identity before touching its factors", async () => {
  const f = fixture();
  f.auth.getUser = async () => ({
    data: { user: { ...owner, id: sessionId } },
    error: null,
  });
  await assert.rejects(
    verifyOwnerTotp(f.auth, credentials, f.ui),
    /live verified identity/,
  );
  assert.deepEqual(
    f.calls.map(([name]) => name),
    ["login"],
  );
});

test("cancels without creating a factor when enrollment is declined", async () => {
  const f = fixture(false);
  f.ui.ask = async () => "CANCEL";
  await assert.rejects(verifyOwnerTotp(f.auth, credentials, f.ui), /cancelled/);
  assert.equal(f.calls.filter(([name]) => name === "enroll").length, 0);
});

test("stops after two rejected codes and removes only its newly created unverified factor", async () => {
  const f = fixture(false);
  let attempts = 0;
  f.auth.mfa.challengeAndVerify = async () => {
    attempts++;
    return { data: null, error: new Error("synthetic-provider-private-error") };
  };
  await assert.rejects(
    verifyOwnerTotp(f.auth, credentials, f.ui),
    /Two code attempts failed/,
  );
  assert.equal(attempts, 2);
  assert.deepEqual(f.calls.find(([name]) => name === "unenroll")[1], {
    factorId,
  });
});

test("preserves an existing factor after rejected codes", async () => {
  const f = fixture();
  f.auth.mfa.challengeAndVerify = async () => ({
    data: null,
    error: new Error("synthetic-provider-private-error"),
  });
  await assert.rejects(
    verifyOwnerTotp(f.auth, credentials, f.ui),
    /Two code attempts failed/,
  );
  assert.equal(f.calls.filter(([name]) => name === "unenroll").length, 0);
});

test("preserves a new factor when the server verified it before the request timed out", async () => {
  const f = fixture(false);
  f.auth.mfa.challengeAndVerify = async () => {
    f.markVerified();
    throw new Error("synthetic-network-timeout");
  };
  await assert.rejects(
    verifyOwnerTotp(f.auth, credentials, f.ui),
    /Two code attempts failed/,
  );
  assert.equal(f.calls.filter(([name]) => name === "unenroll").length, 0);
});

test("rejects a different signed session or expired AAL2 evidence", async () => {
  for (const final of [{ session_id: factorId }, { exp: 0 }, { aal: "aal1" }]) {
    const f = fixture();
    const getClaims = f.auth.getClaims;
    let calls = 0;
    f.auth.getClaims = async () => {
      const result = await getClaims();
      if (calls++) Object.assign(result.data.claims, final);
      return result;
    };
    await assert.rejects(
      verifyOwnerTotp(f.auth, credentials, f.ui),
      /same identity and session/,
    );
  }
});

test("provider failures never include raw private error text", async () => {
  const f = fixture();
  f.auth.signInWithPassword = async () => {
    throw new Error("synthetic-private-password-and-token");
  };
  await assert.rejects(verifyOwnerTotp(f.auth, credentials, f.ui), (error) => {
    assert.ok(!error.message.includes("synthetic-private"));
    return /sign-in failed/.test(error.message);
  });
});

test("recognized provider codes explain the sign-in failure without printing provider messages", async () => {
  for (const [code, explanation] of [
    ["captcha_failed", /requires a fresh browser/],
    ["email_provider_disabled", /sign-in is disabled/],
    ["invalid_credentials", /rejected the email/],
    ["over_request_rate_limit", /request limit/],
  ]) {
    const f = fixture();
    f.auth.signInWithPassword = async () => ({
      data: null,
      error: { code, message: "synthetic-private-token" },
    });
    await assert.rejects(
      verifyOwnerTotp(f.auth, credentials, f.ui),
      (error) => {
        assert.match(error.message, explanation);
        assert.ok(!error.message.includes("synthetic-private-token"));
        return true;
      },
    );
  }
});

test("a CAPTCHA-required sign-in completes one local browser check and sends its token to Supabase once", async () => {
  const f = fixture();
  let attempts = 0,
    browserChecks = 0;
  f.auth.signInWithPassword = async (params) => {
    f.calls.push(["login", params]);
    if (attempts++ === 0)
      return { data: null, error: { code: "captcha_failed" } };
    assert.equal(params.options.captchaToken, "synthetic-turnstile-token");
    return { data: { user: owner }, error: null };
  };
  const ask = f.ui.ask;
  f.ui.ask = (label) =>
    label.startsWith("Cloudflare") ? "synthetic-public-site-key" : ask(label);
  f.ui.openBrowser = async (url) => {
    browserChecks++;
    const result = await fetch(`${url}/complete`, {
      method: "POST",
      headers: {
        Origin: new URL(url).origin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ token: "synthetic-turnstile-token" }),
    });
    assert.equal(result.status, 200);
  };
  await verifyOwnerTotp(f.auth, credentials, f.ui);
  assert.equal(attempts, 2);
  assert.equal(browserChecks, 1);
  for (const [, params] of f.calls.filter(([name]) => name === "login")) {
    assert.equal(params.email, credentials.email);
    assert.equal(params.password, credentials.password);
  }
});

test("a failed browser check does not send another password request or touch factors", async () => {
  const f = fixture();
  let attempts = 0;
  f.auth.signInWithPassword = async () => {
    attempts++;
    return { data: null, error: { code: "captcha_failed" } };
  };
  f.ui.ask = async () => "invalid";
  f.ui.openBrowser = () =>
    assert.fail("Invalid site key must not open a browser.");
  await assert.rejects(
    verifyOwnerTotp(f.auth, credentials, f.ui),
    /No further sign-in attempt/,
  );
  assert.equal(attempts, 1);
  assert.equal(f.calls.length, 0);
});

test("a rejected token stops without another challenge or password retry", async () => {
  const f = fixture();
  let attempts = 0,
    browserChecks = 0;
  f.auth.signInWithPassword = async () => {
    attempts++;
    return {
      data: null,
      error: { code: "captcha_failed", message: "synthetic-private-token" },
    };
  };
  f.ui.ask = async () => "synthetic-public-site-key";
  f.ui.openBrowser = async (url) => {
    browserChecks++;
    await fetch(`${url}/complete`, {
      method: "POST",
      headers: {
        Origin: new URL(url).origin,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ token: "synthetic-rejected-token" }),
    });
  };
  await assert.rejects(verifyOwnerTotp(f.auth, credentials, f.ui), (error) => {
    assert.ok(!error.message.includes("synthetic-private-token"));
    return /requires a fresh browser/.test(error.message);
  });
  assert.equal(attempts, 2);
  assert.equal(browserChecks, 1);
});
