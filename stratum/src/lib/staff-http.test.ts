import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, type NextResponse } from "next/server";
import type { JwtPayload, User } from "@supabase/supabase-js";
import type { StaffAuthRequest } from "./staff-auth-request";
import type { VerifiedStaffIdentity } from "./staff-live-identity";
import type { StaffStepUpProof } from "./staff-mfa";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";
import type { StaffSessionCommand } from "./staff-session-contract";
import { newCsrfToken, RequestDenied, validCsrfToken } from "./request-security";
import { staffCookieName } from "./staff-auth-request";
import { newStaffOAuthBinding, STAFF_OAUTH_LIFETIME_SECONDS } from "./staff-oauth-binding";
import {
  openStaffOAuthHandoff,
  sealStaffOAuthHandoff,
  STAFF_HANDOFF_LIFETIME_SECONDS,
} from "./staff-oauth-handoff";
import { staffPkceCookieDigest } from "./staff-oauth-pkce";
import { privateHandleDigest } from "./staff-session-database";
import { parseStaffSuccess, type StaffClientCommand } from "./staff-response-contract";
import {
  staffCallback,
  staffComplete,
  staffCsrf,
  staffPost,
  staffRuntimeAvailable,
  type StaffPostAction,
} from "./staff-http";

vi.mock("server-only", () => ({}));
const seams = vi.hoisted(() => ({
  configuration:
    vi.fn<typeof import("./staff-runtime-configuration").readStaffRuntimeConfiguration>(),
  createAuth: vi.fn<typeof import("./staff-auth-request").createStaffAuthRequest>(),
  attempt: vi.fn<typeof import("./staff-abuse-control").requireStaffAttempt>(),
  consume: vi.fn<typeof import("./staff-oauth-consumption").consumeStaffOAuthFlow>(),
  identity: vi.fn<typeof import("./staff-live-identity").verifyStaffIdentity>(),
  tokenIdentity: vi.fn<typeof import("./staff-live-identity").verifyStaffTokenIdentity>(),
  identityRequest: vi.fn<typeof import("./staff-live-identity").requireStaffIdentityRequest>(),
  discard: vi.fn<typeof import("./staff-live-identity").discardNewStaffSession>(),
  revoke: vi.fn<typeof import("./staff-live-identity").requestAuthRevocation>(),
  cancel: vi.fn<typeof import("./staff-live-identity").requestPreAdmissionAuthRevocation>(),
  factors: vi.fn<typeof import("./staff-mfa").listAdmissionTotpFactors>(),
  admissionTotp: vi.fn<typeof import("./staff-mfa").verifyAdmissionTotp>(),
  stepUp: vi.fn<typeof import("./staff-mfa").verifySessionStepUp>(),
  admit: vi.fn<typeof import("./staff-session-database").admitPrivateStaffSession>(),
  record: vi.fn<typeof import("./staff-session-database").recordPrivateStaffStepUp>(),
  operation: vi.fn<typeof import("./staff-session-database").runPrivateStaffSessionOperation>(),
}));
vi.mock("./staff-runtime-configuration", () => ({
  readStaffRuntimeConfiguration: seams.configuration,
}));
vi.mock("./staff-abuse-control", () => ({ requireStaffAttempt: seams.attempt }));
vi.mock("./staff-oauth-consumption", () => ({ consumeStaffOAuthFlow: seams.consume }));
vi.mock("./staff-auth-request", async (original) => ({
  ...(await original<typeof import("./staff-auth-request")>()),
  createStaffAuthRequest: seams.createAuth,
}));
vi.mock("./staff-live-identity", () => ({
  verifyStaffIdentity: seams.identity,
  verifyStaffTokenIdentity: seams.tokenIdentity,
  requestAuthRevocation: seams.revoke,
  requireStaffIdentityRequest: seams.identityRequest,
  requestPreAdmissionAuthRevocation: seams.cancel,
  discardNewStaffSession: seams.discard,
}));
vi.mock("./staff-mfa", () => ({
  listAdmissionTotpFactors: seams.factors,
  verifyAdmissionTotp: seams.admissionTotp,
  verifySessionStepUp: seams.stepUp,
}));
vi.mock("./staff-session-database", async (original) => ({
  ...(await original<typeof import("./staff-session-database")>()),
  admitPrivateStaffSession: seams.admit,
  recordPrivateStaffStepUp: seams.record,
  runPrivateStaffSessionOperation: seams.operation,
}));

// Real Web/Next requests, Host/Origin, bounded form, signed CSRF/OAuth binding,
// field parsers, handle digest and selected-command response parser are retained.
// Configuration, Auth adapter/SDK, quotas, flow consumption, identity/MFA and
// database/provider work are synthetic seams. There is no real token association, SQL COMMIT/connection
// cleanup, hosted MFA, provider revocation, Redis or cookie-adapter evidence here.
const now = 1_900_000_000_000;
const config: StaffRuntimeConfiguration = {
  state: "enabled",
  appOrigin: "https://staff.example.invalid",
  supabaseUrl: "https://auth.example.invalid",
  publishableKey: "synthetic-publishable-only",
  csrfSecret: "s".repeat(43),
  secureCookies: true,
  databaseUrl: "postgresql://synthetic_runtime:synthetic_only@db.example.invalid/staff",
  databaseCa: "synthetic-unused-ca",
  databaseHostname: "db.example.invalid",
  rateLimitUrl: "https://synthetic.upstash.io",
  rateLimitToken: "synthetic-unused-rate-token",
};
const userId = "10000000-0000-4000-8000-000000000001";
const authSessionId = "20000000-0000-4000-8000-000000000002";
const currentId = "30000000-0000-4000-8000-000000000003";
const otherId = "40000000-0000-4000-8000-000000000004";
const handle = "h".repeat(43);
const flowId = "synthetic-flow-id";
const pkceCookie = {
  name: `${staffCookieName(config, "auth")}-flow-${flowId}-code-verifier`,
  value: "synthetic-selected-verifier",
};
const pkceDigest = staffPkceCookieDigest(
  [pkceCookie],
  staffCookieName(config, "auth"),
  flowId,
  config.csrfSecret,
);
const providerUrl = `${config.supabaseUrl}/auth/v1/authorize?provider=google`;
const before: VerifiedStaffIdentity = Object.freeze({
  userId,
  authSessionId,
  assurance: "aal1",
  expiresAt: now + 300_000,
});
const refreshed: VerifiedStaffIdentity = Object.freeze({ ...before, assurance: "aal2" });
const projection = { current_session_id: currentId, sessions: [], more_available: false };
const proof: StaffStepUpProof = Object.freeze({
  identity: refreshed,
  handleDigest: privateHandleDigest(handle),
  operation: "sessions.revoke",
  target: otherId,
  factorId: "50000000-0000-4000-8000-000000000005",
  challengeId: "60000000-0000-4000-8000-000000000006",
});
let csrf: string;
let events: string[];
let auth: StaffAuthRequest;
const passwordToken = "synthetic-password-returned-token";
const exchangeToken = "synthetic-exchange-returned-token";
// Only consumed SDK fields are modeled; these are not complete SDK Session/User objects.
function initiatedReply(token: string | undefined) {
  return {
    data: { session: token === undefined ? null : { access_token: token } },
    error: null as Error | null,
  };
}
const getSession = vi.fn(async () => ({
  data: { session: null as object | null },
  error: null as Error | null,
}));
const password = vi.fn<
  (input: {
    email: string;
    password: string;
    options: { captchaToken: string };
  }) => Promise<ReturnType<typeof initiatedReply>>
>(async () => initiatedReply(passwordToken));
// Deliberately permit malformed SDK URL replies at this synthetic boundary.
const google = vi.fn<
  (input: unknown) => Promise<{ data: { url: unknown; flowId: unknown }; error: Error | null }>
>(async () => ({
  data: { url: providerUrl as unknown, flowId: flowId as unknown },
  error: null as Error | null,
}));
const exchange = vi.fn<
  (code: string, options: { flowId: string }) => Promise<ReturnType<typeof initiatedReply>>
>(async () => initiatedReply(exchangeToken));
const clearAuth = vi.fn<() => void>();
const finish = vi.fn<(response: NextResponse) => NextResponse>();

function postRequest(
  action: StaffPostAction,
  fields: Record<string, string> = {},
  options: {
    origin?: string;
    url?: string;
    host?: string;
    method?: string;
    site?: string;
    contentType?: string;
    contentLength?: string;
    raw?: string | ArrayBuffer | ReadableStream<Uint8Array>;
    signal?: AbortSignal;
    cookies?: Record<string, string>;
    cookieCsrf?: string | null;
  } = {},
) {
  const headers = new Headers({
    host: options.host ?? new URL(config.appOrigin).host,
    origin: options.origin ?? config.appOrigin,
    "sec-fetch-site": options.site ?? "same-origin",
    "content-type": options.contentType ?? "application/x-www-form-urlencoded",
  });
  if (options.contentLength !== undefined) headers.set("content-length", options.contentLength);
  const cookies = { ...options.cookies };
  if (options.cookieCsrf !== null)
    cookies[staffCookieName(config, "csrf")] = options.cookieCsrf ?? csrf;
  headers.set(
    "cookie",
    Object.entries(cookies)
      .map(([key, value]) => `${key}=${value}`)
      .join("; "),
  );
  const method = options.method ?? "POST";
  return new NextRequest(options.url ?? `${config.appOrigin}/auth/${action}`, {
    method,
    headers,
    signal: options.signal,
    duplex: "half",
    ...(method === "GET"
      ? {}
      : {
          body:
            options.raw ??
            new URLSearchParams({
              csrf,
              ...(action === "password" ? { captcha_token: "synthetic-token" } : {}),
              ...fields,
            }).toString(),
        }),
  });
}
function post(
  action: StaffPostAction,
  fields: Record<string, string> = {},
  options: Parameters<typeof postRequest>[2] = {},
) {
  const request = postRequest(action, fields, options);
  return { request, result: staffPost(request, action) };
}
function pendingForm(action: StaffPostAction, partial = false) {
  const reading = deferred<void>();
  const controller = new AbortController();
  const cancelBody = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(source) {
      if (partial) source.enqueue(new TextEncoder().encode(`csrf=${csrf}&`));
    },
    cancel: cancelBody,
  });
  const request = postRequest(action, {}, { raw: body, signal: controller.signal });
  const acquire = request.body!.getReader.bind(request.body!);
  vi.spyOn(request.body!, "getReader").mockImplementation(() => {
    const reader = acquire();
    const next = reader.read.bind(reader);
    let calls = 0;
    vi.spyOn(reader, "read").mockImplementation(() => {
      calls += 1;
      if (calls === (partial ? 2 : 1)) reading.resolve();
      return next();
    });
    return reader;
  });
  return { request, body, controller, reading: reading.promise, cancelBody };
}
function sessions(command: StaffSessionCommand, code = "012345") {
  const fields: Record<string, string> = { kind: command.kind };
  if (command.kind === "revoke") fields.session_id = command.sessionId;
  if (command.kind === "revoke" || command.kind === "revoke_all") {
    fields.code = code;
    fields.factor_id = proof.factorId;
  }
  return post("sessions", fields, { cookies: { [staffCookieName(config, "session")]: handle } });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}
function callback(
  options: {
    cookies?: Record<string, string>;
    code?: string;
    bindingTime?: number;
    handoff?: string;
  } = {},
) {
  // Model the already completed, nonmutating GET; only this explicit POST exchanges.
  const binding = newStaffOAuthBinding(
    flowId,
    pkceDigest,
    config,
    config.csrfSecret,
    options.bindingTime,
  );
  const issuedAt = options.bindingTime ?? now;
  const token =
    options.handoff ??
    sealStaffOAuthHandoff(
      { code: options.code ?? "synthetic-code", flowId, binding },
      config,
      config.csrfSecret,
      issuedAt,
    );
  const { selector } = openStaffOAuthHandoff(token, config, config.csrfSecret, issuedAt);
  return staffComplete(
    new NextRequest(`${config.appOrigin}/api/staff/complete`, {
      method: "POST",
      headers: {
        host: new URL(config.appOrigin).host,
        origin: config.appOrigin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
        cookie: Object.entries({
          [staffCookieName(config, "csrf")]: csrf,
          [pkceCookie.name]: pkceCookie.value,
          [staffCookieName(config, "oauth")]: binding,
          [staffCookieName(config, "oauth-handoff")]: token,
          ...options.cookies,
        })
          .map(([key, value]) => `${key}=${value}`)
          .join("; "),
      },
      body: new URLSearchParams({ csrf, selector }).toString(),
    }),
  );
}

function providerFailure(
  options: {
    query?: string;
    cookies?: Record<string, string>;
    bindingTime?: number;
    host?: string;
  } = {},
) {
  const query =
    options.query ??
    new URLSearchParams({
      error: "access_denied",
      error_description: "Synthetic provider detail",
      sb_flow_id: flowId,
    }).toString();
  return staffCallback(
    new NextRequest(`${config.appOrigin}/auth/callback?${query}`, {
      headers: {
        host: options.host ?? new URL(config.appOrigin).host,
        cookie: Object.entries({
          [pkceCookie.name]: pkceCookie.value,
          [staffCookieName(config, "oauth")]: newStaffOAuthBinding(
            flowId,
            pkceDigest,
            config,
            config.csrfSecret,
            options.bindingTime,
          ),
          ...options.cookies,
        })
          .map(([key, value]) => `${key}=${value}`)
          .join("; "),
      },
    }),
  );
}

// Request-local synthetic publication model, NOT the SDK's cookie adapter.
// A preflight leaves a pending write; only finish publishes it. Exchange/cleanup
// replace that modeled write. This defines orchestration, not real SDK behavior.
const modeledAuthCookie = "__Host-synthetic-pending-auth";
function callbackAdapter(label: string) {
  let pending: string | undefined;
  const stored = vi.fn(async () => {
    events.push(`${label}:stored`);
    pending = `${label}-preflight`;
    return { data: { session: null }, error: null };
  });
  const codeExchange = vi.fn<
    (code: string, options: { flowId: string }) => Promise<ReturnType<typeof initiatedReply>>
  >(async () => {
    events.push(`${label}:exchange`);
    pending = `${label}-exchanged`;
    return initiatedReply(exchangeToken);
  });
  const clear = vi.fn(() => {
    events.push(`${label}:clear`);
    pending = "";
  });
  const publish = vi.fn((response: NextResponse) => {
    events.push(`${label}:finish`);
    if (pending !== undefined)
      response.cookies.set(modeledAuthCookie, pending, {
        path: "/",
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        ...(pending === "" ? { maxAge: 0 } : {}),
      });
    return response;
  });
  const adapter = {
    request: new NextRequest(config.appOrigin),
    configuration: config,
    client: {
      auth: {
        getSession: stored,
        exchangeCodeForSession: codeExchange,
      },
    },
    selectedPkceDigest: () => pkceDigest,
    requireUsable: () => {},
    suppressAuthCookiePublication: () => {
      pending = undefined;
    },
    clearAuthCookies: clear,
    finish: publish,
  } as unknown as StaffAuthRequest;
  return { adapter, stored, exchange: codeExchange, clear, finish: publish };
}
function noCallbackAuthority() {
  for (const seam of [
    seams.factors,
    seams.admissionTotp,
    seams.stepUp,
    seams.admit,
    seams.record,
    seams.operation,
    seams.revoke,
    seams.cancel,
  ])
    expect(seam).not.toHaveBeenCalled();
}
function gateDenial(response: NextResponse, local: ReturnType<typeof callbackAdapter>) {
  expect(response.cookies.getAll()).toEqual([]);
  expect(response.headers.has("set-cookie")).toBe(false);
  for (const seam of [
    local.exchange,
    local.clear,
    local.finish,
    seams.identity,
    seams.tokenIdentity,
    seams.discard,
  ])
    expect(seam).not.toHaveBeenCalled();
  noCallbackAuthority();
}
function initiation(kind: "password" | "callback") {
  return kind === "password"
    ? post("password", { email: "synthetic@example.invalid", password: "synthetic-only" }).result
    : callback();
}
function noExternalWork() {
  for (const seam of [
    seams.createAuth,
    seams.attempt,
    seams.consume,
    seams.identity,
    seams.tokenIdentity,
    seams.discard,
    seams.revoke,
    seams.cancel,
    seams.factors,
    seams.admissionTotp,
    seams.stepUp,
    seams.admit,
    seams.record,
    seams.operation,
    getSession,
    password,
    google,
    exchange,
  ])
    expect(seam).not.toHaveBeenCalled();
}
function responseHeaders(response: NextResponse) {
  expect(response.headers.get("cache-control")).toBe(
    "private, no-cache, no-store, must-revalidate, max-age=0",
  );
  expect(response.headers.get("cdn-cache-control")).toBe("no-store");
  expect(response.headers.get("netlify-cdn-cache-control")).toBe("no-store");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
  expect(response.headers.get("expires")).toBe("0");
  expect(response.headers.get("pragma")).toBe("no-cache");
}
async function denied(result: Promise<NextResponse>, status: number) {
  const response = await result;
  expect(response.status).toBe(status);
  responseHeaders(response);
  const body = await response.json();
  expect(Object.keys(body).sort()).toEqual(["message", "ok"]);
  expect(body.ok).toBe(false);
  expect(body.message).not.toContain("synthetic dependency detail");
  return response;
}
async function success(result: Promise<NextResponse>, command: StaffClientCommand) {
  const response = await result;
  expect(response.status).toBe(200);
  responseHeaders(response);
  const body = await response.json();
  expect(parseStaffSuccess(command, body)).toEqual(body);
  return { response, body };
}
function cookie(response: NextResponse, suffix: string, expired = false) {
  const value = response.cookies.get(staffCookieName(config, suffix));
  expect(value).toMatchObject({ path: "/", httpOnly: true, secure: true, sameSite: "lax" });
  expect(value).not.toHaveProperty("domain");
  if (expired) expect(value).toMatchObject({ value: "", maxAge: 0 });
  return value!;
}

async function completedCallback(response: NextResponse) {
  expect(response.status).toBe(200);
  expect(response.headers.has("location")).toBe(false);
  expect(await response.json()).toEqual({ ok: true, next: "/mfa" });
  cookie(response, "oauth", true);
  cookie(response, "oauth-handoff", true);
}

function failedInitiationCookies(response: NextResponse, callbackAttempt: boolean) {
  if (callbackAttempt) {
    cookie(response, "oauth", true);
    cookie(response, "oauth-handoff", true);
    expect(
      response.cookies
        .getAll()
        .map(({ name }) => name)
        .sort(),
    ).toEqual([staffCookieName(config, "oauth"), staffCookieName(config, "oauth-handoff")].sort());
  } else {
    expect(response.cookies.getAll()).toEqual([]);
    expect(response.headers.has("set-cookie")).toBe(false);
  }
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(Date, "now").mockReturnValue(now);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      throw new Error("Unexpected external fetch in synthetic HTTP suite");
    }),
  );
  events = [];
  csrf = newCsrfToken(config.csrfSecret);
  getSession.mockImplementation(async () => {
    events.push("stored");
    return { data: { session: null }, error: null };
  });
  password.mockImplementation(async () => {
    events.push("password");
    return initiatedReply(passwordToken);
  });
  google.mockImplementation(async () => {
    events.push("google");
    return { data: { url: providerUrl, flowId }, error: null };
  });
  exchange.mockImplementation(async () => {
    events.push("exchange");
    return initiatedReply(exchangeToken);
  });
  clearAuth.mockImplementation(() => {
    events.push("clear-auth");
  });
  finish.mockImplementation((response) => {
    events.push("finish");
    return response;
  });
  // This adapter mock only exposes orchestration calls. It does not propagate SDK cookies.
  auth = {
    request: new NextRequest(config.appOrigin),
    configuration: config,
    client: {
      auth: {
        getSession,
        signInWithPassword: password,
        signInWithOAuth: google,
        exchangeCodeForSession: exchange,
      },
    },
    selectedPkceDigest: () => pkceDigest,
    requireUsable: () => {},
    suppressAuthCookiePublication: () => {},
    clearAuthCookies: clearAuth,
    finish,
  } as unknown as StaffAuthRequest;
  seams.configuration.mockReturnValue(config);
  seams.createAuth.mockImplementation(() => {
    events.push("auth");
    return auth;
  });
  seams.attempt.mockImplementation(async () => {
    events.push("quota");
  });
  seams.consume.mockImplementation(async () => {
    events.push("consume");
  });
  seams.identity.mockImplementation(async () => {
    events.push("identity");
    return before;
  });
  seams.tokenIdentity.mockImplementation(async () => {
    events.push("identity");
    return before;
  });
  // The real helper catches rejected/lost provider replies and resolves false.
  // Clearing here only exposes call order; the mocked adapter does not propagate cookies.
  seams.discard.mockImplementation(async (requestAuth) => {
    events.push("discard");
    requestAuth.clearAuthCookies();
    return true;
  });
  seams.factors.mockImplementation(async () => {
    events.push("factors");
    return { factors: [{ id: proof.factorId }] };
  });
  seams.admissionTotp.mockImplementation(async () => {
    events.push("admission-totp");
    return refreshed;
  });
  seams.admit.mockImplementation(async () => {
    events.push("admit");
    return { handle, sessionId: currentId, expiresAt: new Date(now + 600_000) };
  });
  seams.stepUp.mockImplementation(async () => {
    events.push("step-up");
    return proof;
  });
  seams.record.mockImplementation(async () => {
    events.push("record");
  });
  seams.operation.mockImplementation(async (_config, _identity, _handle, command) => {
    events.push(command.kind);
    return command.kind === "list" ? projection : null;
  });
  seams.revoke.mockImplementation(async () => {
    events.push("provider");
    return { acknowledged: true };
  });
  seams.cancel.mockImplementation(async () => {
    events.push("cancel");
    return { acknowledged: true };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("private HTTP orchestration (synthetic external seams; execution deferred)", () => {
  it.each(["disabled", "invalid"] as const)(
    "denies %s configuration before external work",
    async (variant) => {
      if (variant === "disabled") seams.configuration.mockReturnValue({ state: "disabled" });
      else
        seams.configuration.mockImplementation(() => {
          throw new Error("synthetic dependency detail");
        });
      expect(staffRuntimeAvailable()).toBe(false);
      await denied(post("cancel").result, 503);
      noExternalWork();
    },
  );

  it.each([
    {
      name: "URL origin",
      options: { url: "https://elsewhere.example.invalid/auth/cancel" },
      status: 403,
    },
    { name: "Host", options: { host: "elsewhere.example.invalid" }, status: 403 },
    { name: "missing Origin", options: { origin: "" }, status: 403 },
    { name: "cross-origin", options: { origin: "https://elsewhere.example.invalid" }, status: 403 },
    { name: "method", options: { method: "GET" }, status: 403 },
    { name: "same-site metadata", options: { site: "same-site" }, status: 403 },
    { name: "cross-site metadata", options: { site: "cross-site" }, status: 403 },
    { name: "MIME", options: { contentType: "application/json", raw: "{}" }, status: 415 },
    { name: "declared size", options: { contentLength: "8193" }, status: 413 },
    { name: "invalid declared size", options: { contentLength: "-1" }, status: 413 },
    { name: "actual size", options: { raw: "x".repeat(8193) }, status: 413 },
    { name: "duplicate field", options: { raw: "csrf=x&csrf=y" }, status: 400 },
    { name: "unknown field", options: { raw: "identity=synthetic" }, status: 400 },
    { name: "invalid UTF-8", options: { raw: new Uint8Array([0xff]).buffer }, status: 400 },
    { name: "missing CSRF cookie", options: { cookieCsrf: null }, status: 403 },
    { name: "unsigned CSRF cookie", options: { cookieCsrf: "invalid" }, status: 403 },
    { name: "missing submitted nonce", options: { raw: "" }, status: 403 },
  ])("rejects $name before Auth/quota/provider/database work", async ({ options, status }) => {
    await denied(post("cancel", {}, options).result, status);
    noExternalWork();
  });

  it("rejects a different valid signed CSRF nonce before external work", async () => {
    await denied(post("cancel", { csrf: newCsrfToken(config.csrfSecret) }).result, 403);
    noExternalWork();
  });

  // Native/Next streams plus synthetic read/timer/dependency seams; authored, NOT RUN.
  // Local signal observation is not real ingress disconnect propagation or POST rollback.
  async function inboundDenial(result: Promise<NextResponse>, status: number) {
    const response = await result;
    expect(response.status).toBe(status);
    responseHeaders(response);
    expect(await response.json()).toEqual({
      ok: false,
      message: "This request could not be accepted. Check your sign-in or request a new form.",
    });
    expect(response.cookies.getAll()).toEqual([]);
    expect(response.headers.has("set-cookie")).toBe(false);
    noExternalWork();
    for (const seam of [clearAuth, finish, vi.mocked(fetch)]) expect(seam).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  }

  it.each(["password", "google", "admit", "sessions", "cancel", "factors"] as const)(
    "denies pre-aborted %s before acquiring input or Auth",
    async (action) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      controller.abort(new Error("Synthetic disconnect detail"));
      const cancelBody = vi.fn();
      const body = new ReadableStream<Uint8Array>({ cancel: cancelBody });
      const request = postRequest(action, {}, { raw: body, signal: controller.signal });
      const acquire = vi.spyOn(request.body!, "getReader");
      await inboundDenial(staffPost(request, action), 400);
      expect(acquire).not.toHaveBeenCalled();
      expect(cancelBody).not.toHaveBeenCalled();
      expect(body.locked).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(["password", "google", "admit", "sessions", "cancel", "factors"] as const)(
    "discards a cancelled partial %s form before signed-CSRF/Auth/dependencies",
    async (action) => {
      vi.useFakeTimers();
      const { request, body, controller, reading, cancelBody } = pendingForm(action, true);
      const remove = vi.spyOn(request.signal, "removeEventListener");
      const result = staffPost(request, action);
      const rejected = inboundDenial(result, 400);
      await reading;
      noExternalWork();
      expect(events).toEqual([]);
      controller.abort(new Error("Synthetic disconnect detail"));
      await rejected;
      expect(cancelBody).toHaveBeenCalledTimes(1);
      expect(body.locked).toBe(false);
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(["password", "google", "admit", "sessions", "cancel", "factors"] as const)(
    "denies the stalled %s form at one five-second 408 deadline before external work",
    async (action) => {
      vi.useFakeTimers();
      const { request, body, reading, cancelBody } = pendingForm(action);
      const result = staffPost(request, action);
      const rejected = inboundDenial(result, 408);
      await reading;
      await vi.advanceTimersByTimeAsync(4_999);
      noExternalWork();
      expect(body.locked).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      await rejected;
      expect(cancelBody).toHaveBeenCalledTimes(1);
      expect(body.locked).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("sanitizes body acquisition failure without Auth or cookie publication", async () => {
    vi.useFakeTimers();
    const request = postRequest("cancel");
    vi.spyOn(request.body!, "getReader").mockImplementation(() => {
      throw new Error("Synthetic reader dependency detail");
    });
    await inboundDenial(staffPost(request, "cancel"), 400);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    { options: { host: "elsewhere.example.invalid" }, status: 403 },
    { options: { contentType: "application/json" }, status: 415 },
    { options: { contentLength: "8193" }, status: 413 },
  ])(
    "retains Host/media/declared-size preflight priority over cancellation ($status)",
    async ({ options, status }) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      controller.abort();
      const request = postRequest("cancel", {}, { ...options, signal: controller.signal });
      const acquire = vi.spyOn(request.body!, "getReader");
      await inboundDenial(staffPost(request, "cancel"), status);
      expect(acquire).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("waits for the full streamed form before rejecting a different signed nonce", async () => {
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        source = controller;
      },
    });
    const request = postRequest("cancel", {}, { raw: body });
    const result = staffPost(request, "cancel");
    source.enqueue(new TextEncoder().encode(`csrf=${newCsrfToken(config.csrfSecret)}`));
    await Promise.resolve();
    noExternalWork();
    source.close();
    await inboundDenial(result, 403);
    expect(body.locked).toBe(false);
  });

  it.each([false, true])("prepares CSRF without Auth and reuses-valid=%s", async (reuse) => {
    const request = new NextRequest(`${config.appOrigin}/auth/csrf`, {
      headers: {
        host: new URL(config.appOrigin).host,
        "sec-fetch-site": "same-origin",
        ...(reuse ? { cookie: `${staffCookieName(config, "csrf")}=${csrf}` } : {}),
      },
    });
    const response = await staffCsrf(request);
    expect(response.status).toBe(200);
    responseHeaders(response);
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(["csrf", "ok"]);
    expect(body.ok).toBe(true);
    expect(validCsrfToken(body.csrf, config.csrfSecret)).toBe(true);
    expect(cookie(response, "csrf")).toMatchObject({ value: body.csrf, maxAge: 1800 });
    if (reuse) expect(body.csrf).toBe(csrf);
    noExternalWork();
  });

  it.each<Record<string, string>>([
    { host: "elsewhere.example.invalid" },
    { host: new URL(config.appOrigin).host, origin: "https://elsewhere.example.invalid" },
    { host: new URL(config.appOrigin).host, "sec-fetch-site": "same-site" },
  ])("denies foreign CSRF preparation without Auth", async (headers) => {
    await denied(staffCsrf(new NextRequest(`${config.appOrigin}/auth/csrf`, { headers })), 403);
    noExternalWork();
  });

  it("forwards parsed password fields after quota/stored-session preflight", async () => {
    const { request, result } = post("password", {
      email: "  Synthetic@Example.invalid  ",
      password: " synthetic-only ",
    });
    const { response } = await success(result, "password");
    expect(seams.createAuth).toHaveBeenCalledWith(request, config);
    expect(seams.attempt).toHaveBeenCalledWith(config, "password", "synthetic@example.invalid");
    expect(password).toHaveBeenCalledExactlyOnceWith({
      email: "Synthetic@Example.invalid",
      password: " synthetic-only ",
      options: { captchaToken: "synthetic-token" },
    });
    expect(seams.tokenIdentity).toHaveBeenCalledExactlyOnceWith(auth, passwordToken);
    expect(seams.identity).not.toHaveBeenCalled();
    expect(events).toEqual(["auth", "quota", "stored", "password", "identity", "finish"]);
    expect(validCsrfToken(cookie(response, "csrf").value, config.csrfSecret)).toBe(true);
    expect(cookie(response, "csrf").value).not.toBe(csrf);
    expect(seams.admit).not.toHaveBeenCalled();
    expect(seams.discard).not.toHaveBeenCalled();
    expect(clearAuth).not.toHaveBeenCalled();
  });

  it("rejects absent or malformed CAPTCHA tokens before password sign-in", async () => {
    for (const captcha_token of ["", "invalid token", "x".repeat(2049)]) {
      await denied(
        post("password", {
          email: "synthetic@example.invalid",
          password: "synthetic-only",
          captcha_token,
        }).result,
        400,
      );
    }
    await denied(
      post(
        "password",
        {},
        {
          raw: new URLSearchParams({
            csrf,
            email: "synthetic@example.invalid",
            password: "synthetic-only",
          }).toString(),
        },
      ).result,
      400,
    );
    expect(password).not.toHaveBeenCalled();
    expect(seams.admit).not.toHaveBeenCalled();
  });

  it.each(["password", "google"] as const)(
    "blocks %s with an admitted private cookie",
    async (action) => {
      await denied(
        post(
          action,
          {
            ...(action === "password"
              ? { email: "synthetic@example.invalid", password: "synthetic-only" }
              : {}),
          },
          { cookies: { [staffCookieName(config, "session")]: handle } },
        ).result,
        409,
      );
      expect(seams.createAuth).not.toHaveBeenCalled();
      expect(seams.attempt).not.toHaveBeenCalled();
      expect(getSession).not.toHaveBeenCalled();
      expect(password).not.toHaveBeenCalled();
      expect(google).not.toHaveBeenCalled();
      expect(seams.discard).not.toHaveBeenCalled();
      expect(clearAuth).not.toHaveBeenCalled();
    },
  );

  it.each(["password", "google"] as const)(
    "blocks %s stored Auth identity/error before initiation",
    async (action) => {
      for (const reply of [
        { data: { session: {} }, error: null },
        { data: { session: null }, error: new Error("synthetic dependency detail") },
      ]) {
        getSession.mockResolvedValueOnce(reply);
        await denied(
          post(
            action,
            action === "password"
              ? { email: "synthetic@example.invalid", password: "synthetic-only" }
              : {},
          ).result,
          409,
        );
      }
      expect(password).not.toHaveBeenCalled();
      expect(google).not.toHaveBeenCalled();
      expect(seams.identity).not.toHaveBeenCalled();
      expect(seams.discard).not.toHaveBeenCalled();
      expect(clearAuth).not.toHaveBeenCalled();
    },
  );

  it.each(["password", "google", "callback"] as const)(
    "blocks %s malformed or unacknowledged no-session replies before initiation",
    async (kind) => {
      const replies: unknown[] = [
        undefined,
        null,
        {},
        [],
        { data: { session: null } },
        ...[undefined, false, 0, "", {}, new Error("synthetic dependency detail")].map((error) => ({
          data: { session: null },
          error,
        })),
        ...[undefined, null, {}, [], "synthetic", 7, false].map((data) => ({ data, error: null })),
        ...[undefined, false, 0, "", [], {}, { access_token: "synthetic-pre-existing-token" }].map(
          (session) => ({ data: { session }, error: null }),
        ),
      ];
      for (const reply of replies) {
        getSession.mockResolvedValueOnce(reply as Awaited<ReturnType<typeof getSession>>);
        const operation = kind === "google" ? post("google").result : initiation(kind);
        const response = await denied(operation, 409);
        expect(response.cookies.get(staffCookieName(config, "oauth"))).toBeUndefined();
        expect(response.cookies.get(staffCookieName(config, "csrf"))).toBeUndefined();
      }
      expect(getSession).toHaveBeenCalledTimes(replies.length);
      if (kind === "callback") expect(seams.consume).toHaveBeenCalledTimes(replies.length);
      else expect(seams.consume).not.toHaveBeenCalled();
      for (const mock of [
        password,
        google,
        exchange,
        seams.identity,
        seams.tokenIdentity,
        seams.discard,
        clearAuth,
        seams.admit,
        seams.revoke,
      ])
        expect(mock).not.toHaveBeenCalled();
      // Preflight denials retain the existing outside-gate finish policy; no cleanup is authorized.
    },
  );

  describe("deferred initiation quota and stored-session preflight settlement — authored, NOT RUN", () => {
    type Kind = "password" | "google" | "callback";
    const fields = { email: "  Synthetic@Example.invalid  ", password: " synthetic-only " };

    function start(kind: Kind) {
      const binding = newStaffOAuthBinding(flowId, pkceDigest, config, config.csrfSecret, now);
      if (kind === "callback")
        return {
          request: undefined,
          binding,
          result: callback({ cookies: { [staffCookieName(config, "oauth")]: binding } }),
        };
      return { ...post(kind, kind === "password" ? fields : {}), binding };
    }
    function quotaArguments(kind: Kind) {
      expect(seams.attempt).toHaveBeenCalledExactlyOnceWith(
        config,
        kind,
        kind === "password" ? "synthetic@example.invalid" : kind === "google" ? csrf : flowId,
      );
    }
    function adapterArguments(operation: ReturnType<typeof start>) {
      expect(seams.createAuth).toHaveBeenCalledTimes(1);
      const request = seams.createAuth.mock.calls[0][0];
      expect(seams.createAuth).toHaveBeenCalledExactlyOnceWith(request, config);
      if (operation.request) expect(request).toBe(operation.request);
      else {
        expect(request).toBeInstanceOf(NextRequest);
        expect(request.method).toBe("POST");
        expect(request.url).toBe(`${config.appOrigin}/api/staff/complete`);
        expect(request.headers.get("host")).toBe(new URL(config.appOrigin).host);
        expect(request.cookies.get(staffCookieName(config, "oauth"))?.value).toBe(
          operation.binding,
        );
      }
    }
    function noInitiationOrAuthority() {
      for (const mock of [
        password,
        google,
        exchange,
        seams.identity,
        seams.tokenIdentity,
        seams.discard,
        clearAuth,
      ])
        expect(mock).not.toHaveBeenCalled();
      noCallbackAuthority();
    }
    function successEvents(kind: Kind) {
      return kind === "password"
        ? ["password", "identity", "finish"]
        : kind === "google"
          ? ["google", "finish"]
          : ["exchange", "identity", "finish"];
    }
    async function acknowledged(kind: Kind, response: NextResponse, binding: string) {
      expect(getSession).toHaveBeenCalledExactlyOnceWith();
      expect(finish).toHaveBeenCalledExactlyOnceWith(response);
      for (const mock of [seams.discard, clearAuth]) expect(mock).not.toHaveBeenCalled();
      noCallbackAuthority();
      expect(vi.mocked(fetch)).not.toHaveBeenCalled();
      if (kind === "callback") {
        expect(seams.consume).toHaveBeenCalledExactlyOnceWith(config, binding, flowId);
        expect(exchange).toHaveBeenCalledExactlyOnceWith("synthetic-code", { flowId });
        expect(seams.tokenIdentity).toHaveBeenCalledExactlyOnceWith(auth, exchangeToken);
        expect(seams.identity).not.toHaveBeenCalled();
        expect(password).not.toHaveBeenCalled();
        expect(google).not.toHaveBeenCalled();
        await completedCallback(response);
        expect(
          response.cookies
            .getAll()
            .map(({ name }) => name)
            .sort(),
        ).toEqual(
          [
            staffCookieName(config, "csrf"),
            staffCookieName(config, "oauth"),
            staffCookieName(config, "oauth-handoff"),
          ].sort(),
        );
        // The default finish seam does not add redirect headers or propagate SDK cookies.
      } else {
        const { body } = await success(Promise.resolve(response), kind);
        expect(exchange).not.toHaveBeenCalled();
        expect(seams.consume).not.toHaveBeenCalled();
        if (kind === "password") {
          expect(body).toEqual({ ok: true, next: "/mfa" });
          expect(password).toHaveBeenCalledExactlyOnceWith({
            email: "Synthetic@Example.invalid",
            password: fields.password,
            options: { captchaToken: "synthetic-token" },
          });
          expect(seams.tokenIdentity).toHaveBeenCalledExactlyOnceWith(auth, passwordToken);
          expect(seams.identity).not.toHaveBeenCalled();
          expect(google).not.toHaveBeenCalled();
          expect(response.cookies.getAll().map(({ name }) => name)).toEqual([
            staffCookieName(config, "csrf"),
          ]);
        } else {
          expect(body).toEqual({ ok: true, providerUrl });
          expect(google).toHaveBeenCalledExactlyOnceWith({
            provider: "google",
            options: {
              redirectTo: `${config.appOrigin}/auth/callback`,
              skipBrowserRedirect: true,
            },
          });
          expect(cookie(response, "oauth")).toMatchObject({
            value: binding,
            maxAge: STAFF_OAUTH_LIFETIME_SECONDS,
          });
          expect(response.cookies.getAll().map(({ name }) => name)).toEqual([
            staffCookieName(config, "oauth"),
            staffCookieName(config, "oauth-handoff"),
          ]);
          cookie(response, "oauth-handoff", true);
          expect(password).not.toHaveBeenCalled();
          expect(seams.identity).not.toHaveBeenCalled();
          expect(seams.tokenIdentity).not.toHaveBeenCalled();
          expect(response.cookies.get(staffCookieName(config, "csrf"))).toBeUndefined();
        }
      }
      if (kind !== "google") {
        const rotated = cookie(response, "csrf");
        expect(rotated.maxAge).toBe(1800);
        expect(validCsrfToken(rotated.value, config.csrfSecret)).toBe(true);
        expect(rotated.value).not.toBe(csrf);
      }
    }
    async function preflightDenial(response: NextResponse, status: 409 | 429 | 503) {
      expect(response.status).toBe(status);
      responseHeaders(response);
      // Consume once, rather than reading JSON again after the existing denied() helper.
      expect(await response.json()).toEqual({
        ok: false,
        message:
          status === 429
            ? "Too many attempts. Wait before trying again."
            : status === 503
              ? "This operation is unavailable. No success is confirmed."
              : "This request could not be accepted. Check your sign-in or request a new form.",
      });
      expect(response.cookies.getAll()).toEqual([]);
      expect(response.headers.has("set-cookie")).toBe(false);
      noInitiationOrAuthority();
      expect(vi.mocked(fetch)).not.toHaveBeenCalled();
      // Empty modeled response cookies are not evidence about real SDK/browser state.
    }

    describe.each(["password", "google", "callback"] as const)("%s initiation", (kind) => {
      // 3 kinds × 3 quota outcomes = 9 definitions, NOT RUN.
      it.each(["acknowledged", "denied", "lost"] as const)(
        "waits for %s quota settlement before downstream work",
        async (outcome) => {
          const settlement = deferred<void>();
          seams.attempt.mockImplementationOnce(async () => {
            events.push("quota-start");
            await settlement.promise;
            events.push("quota-settled");
            if (outcome === "denied") throw new RequestDenied(429);
            if (outcome === "lost") throw new Error("synthetic dependency detail");
          });
          const operation = start(kind);
          let settled = false;
          const result = operation.result.then((response) => {
            settled = true;
            return response;
          });
          let response!: NextResponse;
          const pending = kind === "callback" ? ["quota-start"] : ["auth", "quota-start"];
          try {
            await vi.waitFor(() => expect(seams.attempt).toHaveBeenCalledTimes(1));
            expect(settled).toBe(false);
            expect(events).toEqual(pending);
            quotaArguments(kind);
            if (kind === "callback") expect(seams.createAuth).not.toHaveBeenCalled();
            else adapterArguments(operation);
            expect(getSession).not.toHaveBeenCalled();
            noInitiationOrAuthority();
            expect(seams.consume).not.toHaveBeenCalled();
            expect(finish).not.toHaveBeenCalled();
          } finally {
            settlement.resolve();
            response = await result;
          }
          expect(settled).toBe(true);
          quotaArguments(kind);
          if (outcome === "acknowledged") {
            adapterArguments(operation);
            expect(events).toEqual([
              ...pending,
              "quota-settled",
              ...(kind === "callback" ? ["consume", "auth"] : []),
              "stored",
              ...successEvents(kind),
            ]);
            await acknowledged(kind, response, operation.binding);
          } else {
            expect(events).toEqual([
              ...pending,
              "quota-settled",
              ...(kind === "callback" ? [] : ["finish"]),
            ]);
            expect(seams.consume).not.toHaveBeenCalled();
            expect(getSession).not.toHaveBeenCalled();
            if (kind === "callback") {
              expect(seams.createAuth).not.toHaveBeenCalled();
              expect(finish).not.toHaveBeenCalled();
            } else {
              adapterArguments(operation);
              expect(finish).toHaveBeenCalledExactlyOnceWith(response);
            }
            await preflightDenial(response, outcome === "denied" ? 429 : 503);
          }
        },
      );

      // 3 kinds × 5 stored-session outcomes = 15 definitions, NOT RUN.
      it.each([
        "acknowledged empty",
        "existing session",
        "stored error",
        "unacknowledged empty",
        "thrown",
      ] as const)("waits for %s stored-session settlement before initiation", async (outcome) => {
        const settlement = deferred<void>();
        getSession.mockImplementationOnce(async () => {
          events.push("stored-start");
          await settlement.promise;
          events.push("stored-settled");
          if (outcome === "thrown") throw new Error("synthetic dependency detail");
          if (outcome === "existing session")
            return {
              data: { session: { access_token: "synthetic-pre-existing-token" } },
              error: null,
            };
          if (outcome === "stored error")
            return { data: { session: null }, error: new Error("synthetic dependency detail") };
          // Deliberately malformed SDK boundary: a missing acknowledgement is not null.
          if (outcome === "unacknowledged empty")
            return { data: { session: null } } as Awaited<ReturnType<typeof getSession>>;
          return { data: { session: null }, error: null };
        });
        const operation = start(kind);
        let settled = false;
        const result = operation.result.then((response) => {
          settled = true;
          return response;
        });
        let response!: NextResponse;
        const pending =
          kind === "callback"
            ? ["quota", "consume", "auth", "stored-start"]
            : ["auth", "quota", "stored-start"];
        try {
          await vi.waitFor(() => expect(getSession).toHaveBeenCalledTimes(1));
          expect(settled).toBe(false);
          expect(events).toEqual(pending);
          quotaArguments(kind);
          adapterArguments(operation);
          expect(getSession).toHaveBeenCalledExactlyOnceWith();
          noInitiationOrAuthority();
          if (kind === "callback")
            expect(seams.consume).toHaveBeenCalledExactlyOnceWith(
              config,
              operation.binding,
              flowId,
            );
          else expect(seams.consume).not.toHaveBeenCalled();
          expect(finish).not.toHaveBeenCalled();
        } finally {
          settlement.resolve();
          response = await result;
        }
        expect(settled).toBe(true);
        quotaArguments(kind);
        adapterArguments(operation);
        expect(getSession).toHaveBeenCalledExactlyOnceWith();
        if (outcome === "acknowledged empty") {
          expect(events).toEqual([...pending, "stored-settled", ...successEvents(kind)]);
          await acknowledged(kind, response, operation.binding);
        } else {
          expect(events).toEqual([...pending, "stored-settled", "finish"]);
          // Retain outside-gate finish; no attempted initiation authorizes token cleanup.
          expect(finish).toHaveBeenCalledExactlyOnceWith(response);
          await preflightDenial(response, outcome === "thrown" ? 503 : 409);
        }
      });
    });
  });

  describe("deferred provider and post-initiation identity settlement — authored, NOT RUN", () => {
    type Kind = "password" | "google" | "callback";
    const fields = { email: "  Synthetic@Example.invalid  ", password: " synthetic-only " };

    function start(kind: Kind) {
      const binding = newStaffOAuthBinding(flowId, pkceDigest, config, config.csrfSecret, now);
      if (kind === "callback")
        return {
          request: undefined,
          binding,
          result: callback({ cookies: { [staffCookieName(config, "oauth")]: binding } }),
        };
      return { ...post(kind, kind === "password" ? fields : {}), binding };
    }
    function initiationArguments(kind: Kind, operation: ReturnType<typeof start>) {
      expect(seams.attempt).toHaveBeenCalledExactlyOnceWith(
        config,
        kind,
        kind === "password" ? "synthetic@example.invalid" : kind === "google" ? csrf : flowId,
      );
      expect(seams.createAuth).toHaveBeenCalledTimes(1);
      const request = seams.createAuth.mock.calls[0][0];
      expect(seams.createAuth).toHaveBeenCalledExactlyOnceWith(request, config);
      if (operation.request) expect(request).toBe(operation.request);
      else {
        expect(request).toBeInstanceOf(NextRequest);
        expect(request.method).toBe("POST");
        expect(request.url).toBe(`${config.appOrigin}/api/staff/complete`);
        expect(request.cookies.get(staffCookieName(config, "oauth"))?.value).toBe(
          operation.binding,
        );
        expect(request.headers.get("host")).toBe(new URL(config.appOrigin).host);
      }
      expect(getSession).toHaveBeenCalledExactlyOnceWith();
      if (kind === "password")
        expect(password).toHaveBeenCalledExactlyOnceWith({
          email: "Synthetic@Example.invalid",
          password: fields.password,
          options: { captchaToken: "synthetic-token" },
        });
      else expect(password).not.toHaveBeenCalled();
      if (kind === "google")
        expect(google).toHaveBeenCalledExactlyOnceWith({
          provider: "google",
          options: {
            redirectTo: `${config.appOrigin}/auth/callback`,
            skipBrowserRedirect: true,
          },
        });
      else expect(google).not.toHaveBeenCalled();
      if (kind === "callback") {
        expect(seams.consume).toHaveBeenCalledExactlyOnceWith(config, operation.binding, flowId);
        expect(exchange).toHaveBeenCalledExactlyOnceWith("synthetic-code", { flowId });
      } else {
        expect(seams.consume).not.toHaveBeenCalled();
        expect(exchange).not.toHaveBeenCalled();
      }
      noCallbackAuthority();
      expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    }
    async function acknowledged(kind: Kind, response: NextResponse, binding: string) {
      expect(finish).toHaveBeenCalledExactlyOnceWith(response);
      expect(seams.discard).not.toHaveBeenCalled();
      expect(clearAuth).not.toHaveBeenCalled();
      if (kind === "callback") {
        await completedCallback(response);
        expect(
          response.cookies
            .getAll()
            .map(({ name }) => name)
            .sort(),
        ).toEqual(
          [
            staffCookieName(config, "csrf"),
            staffCookieName(config, "oauth"),
            staffCookieName(config, "oauth-handoff"),
          ].sort(),
        );
        // Mocked finish does not add redirect headers or propagate SDK cookies.
      } else {
        const { body } = await success(Promise.resolve(response), kind);
        expect(body).toEqual(
          kind === "password" ? { ok: true, next: "/mfa" } : { ok: true, providerUrl },
        );
        expect(response.cookies.getAll().map(({ name }) => name)).toEqual([
          staffCookieName(config, kind === "password" ? "csrf" : "oauth"),
          ...(kind === "google" ? [staffCookieName(config, "oauth-handoff")] : []),
        ]);
        if (kind === "google")
          expect(cookie(response, "oauth")).toMatchObject({
            value: binding,
            maxAge: STAFF_OAUTH_LIFETIME_SECONDS,
          });
      }
      if (kind === "google") {
        expect(seams.identity).not.toHaveBeenCalled();
        expect(seams.tokenIdentity).not.toHaveBeenCalled();
        expect(response.cookies.get(staffCookieName(config, "csrf"))).toBeUndefined();
      } else {
        expect(seams.tokenIdentity).toHaveBeenCalledExactlyOnceWith(
          auth,
          kind === "password" ? passwordToken : exchangeToken,
        );
        expect(seams.identity).not.toHaveBeenCalled();
        const rotated = cookie(response, "csrf");
        expect(rotated.maxAge).toBe(1800);
        expect(validCsrfToken(rotated.value, config.csrfSecret)).toBe(true);
        expect(rotated.value).not.toBe(csrf);
      }
      expect(response.cookies.get(staffCookieName(config, "session"))).toBeUndefined();
    }
    async function settlementDenial(response: NextResponse, status: 401 | 503, kind: Kind) {
      expect(response.status).toBe(status);
      responseHeaders(response);
      // Read once: denied() already consumes JSON and is intentionally not used here.
      expect(await response.json()).toEqual({
        ok: false,
        message:
          status === 503
            ? "This operation is unavailable. No success is confirmed."
            : "This request could not be accepted. Check your sign-in or request a new form.",
      });
      failedInitiationCookies(response, kind === "callback");
      expect(finish).toHaveBeenCalledExactlyOnceWith(response);
      // Nonpublishing finish models orchestration, not real SDK/browser state.
    }

    describe.each(["password", "google", "callback"] as const)("%s provider settlement", (kind) => {
      // 3 request kinds × 3 provider outcomes = 9 definitions, NOT RUN.
      it.each(["acknowledged", "returned error", "lost"] as const)(
        "waits for %s before identity or finish",
        async (outcome) => {
          const settlement = deferred<void>();
          async function waitForProvider() {
            events.push("provider-start");
            await settlement.promise;
            events.push("provider-settled");
            if (outcome === "lost") throw new Error("synthetic dependency detail");
          }
          if (kind === "google")
            google.mockImplementationOnce(async () => {
              await waitForProvider();
              return {
                data: { url: providerUrl, flowId },
                error:
                  outcome === "returned error" ? new Error("synthetic dependency detail") : null,
              };
            });
          else {
            const sdk = kind === "password" ? password : exchange;
            sdk.mockImplementationOnce(async () => {
              await waitForProvider();
              return outcome === "returned error"
                ? { data: { session: null }, error: new Error("synthetic dependency detail") }
                : initiatedReply(kind === "password" ? passwordToken : exchangeToken);
            });
          }
          const operation = start(kind);
          let settled = false;
          const result = operation.result.then((response) => {
            settled = true;
            return response;
          });
          let response!: NextResponse;
          const pending =
            kind === "callback"
              ? ["quota", "consume", "auth", "stored", "provider-start"]
              : ["auth", "quota", "stored", "provider-start"];
          try {
            await vi.waitFor(() => expect(events).toContain("provider-start"));
            expect(settled).toBe(false);
            expect(events).toEqual(pending);
            initiationArguments(kind, operation);
            for (const mock of [
              seams.identity,
              seams.tokenIdentity,
              seams.discard,
              clearAuth,
              finish,
            ])
              expect(mock).not.toHaveBeenCalled();
          } finally {
            settlement.resolve();
            response = await result;
          }
          expect(settled).toBe(true);
          initiationArguments(kind, operation);
          if (outcome === "acknowledged") {
            expect(events).toEqual([
              ...pending,
              "provider-settled",
              ...(kind === "google" ? [] : ["identity"]),
              "finish",
            ]);
            await acknowledged(kind, response, operation.binding);
          } else {
            expect(seams.identity).not.toHaveBeenCalled();
            expect(seams.tokenIdentity).not.toHaveBeenCalled();
            if (kind === "google") {
              expect(events).toEqual([...pending, "provider-settled", "finish"]);
              expect(seams.discard).not.toHaveBeenCalled();
              expect(clearAuth).not.toHaveBeenCalled();
            } else {
              expect(events).toEqual([
                ...pending,
                "provider-settled",
                "discard",
                "clear-auth",
                "finish",
              ]);
              // No successful provider acknowledgement means no adopted cleanup token.
              expect(seams.discard).toHaveBeenCalledExactlyOnceWith(auth, undefined);
              expect(clearAuth).toHaveBeenCalledExactlyOnceWith();
            }
            await settlementDenial(
              response,
              outcome === "returned error" && kind !== "google" ? 401 : 503,
              kind,
            );
          }
        },
      );
    });

    describe.each(["password", "callback"] as const)(
      "%s post-initiation identity settlement",
      (kind) => {
        // 2 request kinds × 3 identity outcomes = 6 definitions, NOT RUN.
        it.each(["acknowledged", "denied", "lost"] as const)(
          "waits for %s identity before response or cleanup",
          async (outcome) => {
            const settlement = deferred<void>();
            seams.tokenIdentity.mockImplementationOnce(async () => {
              events.push("identity-start");
              await settlement.promise;
              events.push("identity-settled");
              if (outcome === "denied") throw new RequestDenied(401);
              if (outcome === "lost") throw new Error("synthetic dependency detail");
              return before;
            });
            const operation = start(kind);
            let settled = false;
            const result = operation.result.then((response) => {
              settled = true;
              return response;
            });
            let response!: NextResponse;
            const pending =
              kind === "callback"
                ? ["quota", "consume", "auth", "stored", "exchange", "identity-start"]
                : ["auth", "quota", "stored", "password", "identity-start"];
            try {
              await vi.waitFor(() => expect(seams.tokenIdentity).toHaveBeenCalledTimes(1));
              expect(settled).toBe(false);
              expect(events).toEqual(pending);
              initiationArguments(kind, operation);
              expect(seams.tokenIdentity).toHaveBeenCalledExactlyOnceWith(
                auth,
                kind === "password" ? passwordToken : exchangeToken,
              );
              expect(seams.identity).not.toHaveBeenCalled();
              for (const mock of [seams.discard, clearAuth, finish])
                expect(mock).not.toHaveBeenCalled();
            } finally {
              settlement.resolve();
              response = await result;
            }
            expect(settled).toBe(true);
            initiationArguments(kind, operation);
            expect(seams.tokenIdentity).toHaveBeenCalledExactlyOnceWith(
              auth,
              kind === "password" ? passwordToken : exchangeToken,
            );
            expect(seams.identity).not.toHaveBeenCalled();
            if (outcome === "acknowledged") {
              expect(events).toEqual([...pending, "identity-settled", "finish"]);
              await acknowledged(kind, response, operation.binding);
            } else {
              expect(events).toEqual([
                ...pending,
                "identity-settled",
                "discard",
                "clear-auth",
                "finish",
              ]);
              // Identity denial cleans only the token acknowledged by this initiation.
              expect(seams.discard).toHaveBeenCalledExactlyOnceWith(
                auth,
                kind === "password" ? passwordToken : exchangeToken,
              );
              expect(clearAuth).toHaveBeenCalledExactlyOnceWith();
              await settlementDenial(response, outcome === "denied" ? 401 : 503, kind);
            }
          },
        );
      },
    );
  });

  describe("HTTP with real identity and cleanup helpers — authored, NOT RUN", () => {
    // Real local validators/WeakMap association/cleanup execute when these definitions
    // run. SDK replies, request adapter, quotas, consumption and finish stay synthetic;
    // there is no signature verification, provider revocation or cookie propagation.
    type Kind = "password" | "callback";
    async function realIdentity(kind: Kind) {
      const actual =
        await vi.importActual<typeof import("./staff-live-identity")>("./staff-live-identity");
      const token = kind === "password" ? passwordToken : exchangeToken;
      const claims: JwtPayload = {
        iss: `${config.supabaseUrl}/auth/v1`,
        sub: userId,
        aud: "authenticated",
        role: "authenticated",
        aal: "aal1",
        session_id: authSessionId,
        iat: now / 1000 - 60,
        exp: now / 1000 + 300,
      };
      const user: User = {
        id: userId,
        aud: "authenticated",
        app_metadata: {},
        user_metadata: {},
        created_at: new Date(now - 120_000).toISOString(),
        email: "synthetic@example.invalid",
        email_confirmed_at: new Date(now - 60_000).toISOString(),
        is_anonymous: false,
      };
      const signed = {
        data: { claims } as { claims: JwtPayload } | null,
        error: null as Error | null,
      };
      const live = { data: { user: user as User | null }, error: null as Error | null };
      const getClaims = vi.fn<(accessToken: string) => Promise<typeof signed>>(async () => {
        events.push("claims");
        return signed;
      });
      const getUser = vi.fn<(accessToken: string) => Promise<typeof live>>(async () => {
        events.push("user");
        return live;
      });
      const signOut = vi.fn<
        (accessToken: string, scope: "local" | "global") => Promise<{ error: Error | null }>
      >(async () => {
        events.push("cleanup-start", "cleanup-settled");
        return { error: null };
      });
      // Replace only the consumed SDK seam, never instantiate a provider client.
      auth = {
        ...auth,
        client: {
          auth: {
            getSession,
            signInWithPassword: password,
            signInWithOAuth: google,
            exchangeCodeForSession: exchange,
            getClaims,
            getUser,
            admin: { signOut },
          },
        },
      } as unknown as StaffAuthRequest;
      let identity: VerifiedStaffIdentity | undefined;
      seams.tokenIdentity.mockImplementation(async (requestAuth, accessToken) => {
        events.push("identity");
        identity = await actual.verifyStaffTokenIdentity(requestAuth, accessToken);
        return identity;
      });
      seams.identityRequest.mockImplementation(actual.requireStaffIdentityRequest);
      seams.discard.mockImplementation(async (requestAuth, accessToken) => {
        events.push("discard");
        return actual.discardNewStaffSession(requestAuth, accessToken);
      });
      return {
        actual,
        token,
        claims,
        user,
        signed,
        live,
        getClaims,
        getUser,
        signOut,
        identity: () => identity,
      };
    }
    function prior(kind: Kind) {
      return kind === "password"
        ? ["auth", "quota", "stored", "password", "identity"]
        : ["quota", "consume", "auth", "stored", "exchange", "identity"];
    }
    function exactCalls(
      kind: Kind,
      f: Awaited<ReturnType<typeof realIdentity>>,
      userLookup: boolean,
    ) {
      expect(seams.tokenIdentity).toHaveBeenCalledExactlyOnceWith(auth, f.token);
      expect(seams.identity).not.toHaveBeenCalled();
      expect(getSession).toHaveBeenCalledExactlyOnceWith();
      expect(f.getClaims).toHaveBeenCalledExactlyOnceWith(f.token);
      if (userLookup) expect(f.getUser).toHaveBeenCalledExactlyOnceWith(f.token);
      else expect(f.getUser).not.toHaveBeenCalled();
      expect(seams.createAuth).toHaveBeenCalledTimes(1);
      expect(seams.createAuth.mock.results[0].value).toBe(auth);
      expect(seams.attempt).toHaveBeenCalledExactlyOnceWith(
        config,
        kind,
        kind === "password" ? "synthetic@example.invalid" : flowId,
      );
      if (kind === "password") {
        expect(password).toHaveBeenCalledExactlyOnceWith({
          email: "synthetic@example.invalid",
          password: "synthetic-only",
          options: { captchaToken: "synthetic-token" },
        });
        expect(exchange).not.toHaveBeenCalled();
        expect(seams.consume).not.toHaveBeenCalled();
      } else {
        expect(exchange).toHaveBeenCalledExactlyOnceWith("synthetic-code", { flowId });
        expect(seams.consume).toHaveBeenCalledTimes(1);
        expect(seams.consume).toHaveBeenCalledWith(config, expect.any(String), flowId);
        const binding = seams.createAuth.mock.calls[0][0].cookies.get(
          staffCookieName(config, "oauth"),
        )?.value;
        expect(seams.consume).toHaveBeenCalledExactlyOnceWith(config, binding, flowId);
        expect(password).not.toHaveBeenCalled();
      }
      expect(google).not.toHaveBeenCalled();
      noCallbackAuthority();
      expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    }
    async function identitySuccess(
      kind: Kind,
      response: NextResponse,
      f: Awaited<ReturnType<typeof realIdentity>>,
    ) {
      expect(f.identity()).toEqual(before);
      expect(Object.isFrozen(f.identity())).toBe(true);
      expect(() => f.actual.requireStaffIdentityRequest(auth, f.identity()!)).not.toThrow();
      expect(() => f.actual.requireStaffIdentityRequest({ ...auth }, f.identity()!)).toThrow(
        RequestDenied,
      );
      expect(() =>
        f.actual.requireStaffIdentityRequest(auth, Object.freeze({ ...f.identity()! })),
      ).toThrow(RequestDenied);
      expect(() => f.actual.requireStaffIdentityRequest(auth, f.identity()!, true)).toThrow(
        RequestDenied,
      );
      expect(finish).toHaveBeenCalledExactlyOnceWith(response);
      for (const mock of [seams.discard, f.signOut, clearAuth]) expect(mock).not.toHaveBeenCalled();
      if (kind === "password") {
        const { body } = await success(Promise.resolve(response), "password");
        expect(body).toEqual({ ok: true, next: "/mfa" });
        expect(response.cookies.getAll().map(({ name }) => name)).toEqual([
          staffCookieName(config, "csrf"),
        ]);
      } else {
        await completedCallback(response);
        expect(
          response.cookies
            .getAll()
            .map(({ name }) => name)
            .sort(),
        ).toEqual(
          [
            staffCookieName(config, "csrf"),
            staffCookieName(config, "oauth"),
            staffCookieName(config, "oauth-handoff"),
          ].sort(),
        );
      }
      const rotated = cookie(response, "csrf");
      expect(rotated.maxAge).toBe(1800);
      expect(validCsrfToken(rotated.value, config.csrfSecret)).toBe(true);
      expect(rotated.value).not.toBe(csrf);
      expect(response.cookies.get(staffCookieName(config, "session"))).toBeUndefined();
    }
    async function identityDenial(
      response: NextResponse,
      status: 400 | 401 | 503,
      f: Awaited<ReturnType<typeof realIdentity>>,
      kind: Kind,
    ) {
      await denied(Promise.resolve(response), status);
      failedInitiationCookies(response, kind === "callback");
      expect(finish).toHaveBeenCalledExactlyOnceWith(response);
      expect(seams.discard).toHaveBeenCalledExactlyOnceWith(auth, f.token);
      expect(f.signOut).toHaveBeenCalledExactlyOnceWith(f.token, "local");
      expect(clearAuth).toHaveBeenCalledExactlyOnceWith();
      expect(f.identity()).toBeUndefined();
      // Empty cookies here reflect the nonpublishing finish seam, not SDK state.
    }

    describe.each(["password", "callback"] as const)("%s exact-token orchestration", (kind) => {
      // 2 kinds × 2 storage variants = 4 definitions. Only the empty preflight is read.
      it.each(["changed", "unavailable"] as const)(
        "excludes %s storage after acknowledgement",
        async (variant) => {
          const f = await realIdentity(kind);
          getSession.mockImplementationOnce(async () => {
            events.push("stored");
            return { data: { session: null }, error: null };
          });
          getSession.mockImplementation(async () => {
            events.push("unexpected-storage");
            if (variant === "unavailable") throw new Error("synthetic storage detail");
            return {
              data: { session: { access_token: "synthetic-unrelated-storage-token" } },
              error: null,
            };
          });
          const response = await initiation(kind);
          expect(events).toEqual([...prior(kind), "claims", "user", "finish"]);
          exactCalls(kind, f, true);
          await identitySuccess(kind, response, f);
        },
      );

      describe.each(["claims", "user"] as const)("pending %s lookup", (stage) => {
        // 2 kinds × 2 lookup stages × 4 settlements = 16 definitions.
        it.each(["acknowledged", "returned error", "lost", "expired"] as const)(
          "waits for %s without cleanup or publication",
          async (outcome) => {
            const f = await realIdentity(kind);
            const settlement = deferred<void>();
            async function waitForLookup() {
              events.push(`${stage}-start`);
              await settlement.promise;
              events.push(`${stage}-settled`);
              if (outcome === "lost") throw new Error("synthetic lookup detail");
              if (outcome === "expired") vi.mocked(Date.now).mockReturnValue(now + 300_000);
            }
            if (stage === "claims")
              f.getClaims.mockImplementationOnce(async () => {
                await waitForLookup();
                return outcome === "returned error"
                  ? { data: null, error: new Error("synthetic claims detail") }
                  : f.signed;
              });
            else
              f.getUser.mockImplementationOnce(async () => {
                await waitForLookup();
                return outcome === "returned error"
                  ? { data: { user: null }, error: new Error("synthetic user detail") }
                  : f.live;
              });
            let settled = false;
            const result = initiation(kind).then((response) => {
              settled = true;
              return response;
            });
            let response!: NextResponse;
            const pending = [
              ...prior(kind),
              ...(stage === "user" ? ["claims"] : []),
              `${stage}-start`,
            ];
            try {
              await vi.waitFor(() => expect(events).toContain(`${stage}-start`));
              expect(settled).toBe(false);
              expect(events).toEqual(pending);
              exactCalls(kind, f, stage === "user");
              expect(f.identity()).toBeUndefined();
              for (const mock of [seams.discard, f.signOut, clearAuth, finish])
                expect(mock).not.toHaveBeenCalled();
            } finally {
              settlement.resolve();
              response = await result;
            }
            const userLookup =
              stage === "user" || outcome === "acknowledged" || outcome === "expired";
            exactCalls(kind, f, userLookup);
            const lookups = [
              ...pending,
              `${stage}-settled`,
              ...(stage === "claims" && userLookup ? ["user"] : []),
            ];
            if (outcome === "acknowledged") {
              expect(events).toEqual([...lookups, "finish"]);
              await identitySuccess(kind, response, f);
            } else {
              expect(events).toEqual([
                ...lookups,
                "discard",
                "cleanup-start",
                "cleanup-settled",
                "clear-auth",
                "finish",
              ]);
              await identityDenial(response, outcome === "lost" ? 503 : 401, f, kind);
            }
          },
        );
      });

      // 2 kinds × 3 cleanup settlements = 6 definitions; failed live identity has
      // no association. Cleanup still uses only the initiating operation's token.
      it.each(["acknowledged", "returned error", "lost"] as const)(
        "awaits %s real-helper cleanup after invalid live identity",
        async (outcome) => {
          const f = await realIdentity(kind);
          f.user.id = otherId;
          const settlement = deferred<void>();
          f.signOut.mockImplementationOnce(async () => {
            events.push("cleanup-start");
            await settlement.promise;
            events.push("cleanup-settled");
            if (outcome === "lost") throw new Error("synthetic cleanup detail");
            return {
              error: outcome === "returned error" ? new Error("synthetic cleanup detail") : null,
            };
          });
          let settled = false;
          const result = initiation(kind).then((response) => {
            settled = true;
            return response;
          });
          let response!: NextResponse;
          const pending = [...prior(kind), "claims", "user", "discard", "cleanup-start"];
          try {
            await vi.waitFor(() => expect(f.signOut).toHaveBeenCalledTimes(1));
            expect(settled).toBe(false);
            expect(events).toEqual(pending);
            exactCalls(kind, f, true);
            expect(seams.discard).toHaveBeenCalledExactlyOnceWith(auth, f.token);
            expect(f.signOut).toHaveBeenCalledExactlyOnceWith(f.token, "local");
            expect(f.identity()).toBeUndefined();
            for (const mock of [clearAuth, finish]) expect(mock).not.toHaveBeenCalled();
          } finally {
            settlement.resolve();
            response = await result;
          }
          expect(events).toEqual([...pending, "cleanup-settled", "clear-auth", "finish"]);
          exactCalls(kind, f, true);
          await identityDenial(response, 401, f, kind);
          await expect(seams.discard.mock.results[0].value).resolves.toBe(
            outcome === "acknowledged",
          );
        },
      );
    });
  });

  it("returns a strict Google response with a signed browser flow binding", async () => {
    const { response, body } = await success(post("google").result, "google");
    expect(body).toEqual({ ok: true, providerUrl });
    expect(google).toHaveBeenCalledExactlyOnceWith({
      provider: "google",
      options: {
        redirectTo: `${config.appOrigin}/auth/callback`,
        skipBrowserRedirect: true,
      },
    });
    expect(cookie(response, "oauth")).toMatchObject({
      value: newStaffOAuthBinding(flowId, pkceDigest, config, config.csrfSecret, now),
      maxAge: 600,
    });
    expect(response.cookies.get(staffCookieName(config, "csrf"))).toBeUndefined();
    expect(seams.identity).not.toHaveBeenCalled();
    expect(seams.discard).not.toHaveBeenCalled();
    expect(clearAuth).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    {},
    7,
    "",
    "invalid-url",
    "x".repeat(4097),
    `${providerUrl}&provider=google`,
    `${providerUrl}&provider=email`,
    "https://elsewhere.example.invalid/auth/v1/authorize?provider=google",
    `${config.supabaseUrl}/elsewhere?provider=google`,
    "https://synthetic:synthetic@auth.example.invalid/auth/v1/authorize?provider=google",
    `${providerUrl}#fragment`,
    `${config.supabaseUrl}/auth/v1/authorize?provider=email`,
    `${config.supabaseUrl}/auth/v1/authorize`,
  ])("rejects unsupported Google destination %# without returning a binding", async (url) => {
    google.mockResolvedValueOnce({ data: { url, flowId }, error: null });
    const response = await denied(post("google").result, 503);
    expect(response.cookies.get(staffCookieName(config, "oauth"))).toBeUndefined();
    expect(google).toHaveBeenCalledTimes(1);
    expect(seams.identity).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    null,
    {},
    [],
    { data: { url: providerUrl, flowId } },
    ...[undefined, false, 0, "", {}].map((error) => ({
      data: { url: providerUrl, flowId },
      error,
    })),
    ...[undefined, null, {}, [], "synthetic", 7, false].map((data) => ({ data, error: null })),
    ...[undefined, null, false, 0, 7, {}, [], ""].map((returnedFlow) => ({
      data: { url: providerUrl, flowId: returnedFlow },
      error: null,
    })),
  ])(
    "denies unacknowledged or malformed Google reply %# without publishing a binding",
    async (reply) => {
      google.mockResolvedValueOnce(reply as Awaited<ReturnType<typeof google>>);
      const response = await denied(post("google").result, 503);
      expect(response.cookies.get(staffCookieName(config, "oauth"))).toBeUndefined();
      expect(response.cookies.get(staffCookieName(config, "csrf"))).toBeUndefined();
      expect(google).toHaveBeenCalledTimes(1);
      for (const mock of [
        password,
        exchange,
        seams.consume,
        seams.identity,
        seams.tokenIdentity,
        seams.discard,
        clearAuth,
        seams.admit,
        seams.revoke,
      ])
        expect(mock).not.toHaveBeenCalled();
    },
  );

  it.each([
    { variant: "missing-flow", returnedFlow: null, status: 503 },
    { variant: "invalid-flow", returnedFlow: "bad!", status: 403 },
    { variant: "provider-error", returnedFlow: flowId, status: 503 },
  ] as const)("denies Google $variant", async ({ variant, returnedFlow, status }) => {
    google.mockResolvedValueOnce({
      data: { url: providerUrl, flowId: returnedFlow },
      error: variant === "provider-error" ? new Error("synthetic dependency detail") : null,
    });
    const response = await denied(post("google").result, status);
    expect(response.cookies.get(staffCookieName(config, "oauth"))).toBeUndefined();
    expect(google).toHaveBeenCalledTimes(1);
    expect(seams.identity).not.toHaveBeenCalled();
  });

  it.each([
    { action: "admit", stage: "csrf", outcome: "denied" },
    { action: "admit", stage: "csrf", outcome: "lost" },
    { action: "admit", stage: "user", outcome: "denied" },
    { action: "admit", stage: "user", outcome: "lost" },
    { action: "factors", stage: "csrf", outcome: "denied" },
    { action: "factors", stage: "csrf", outcome: "lost" },
    { action: "factors", stage: "user", outcome: "denied" },
    { action: "factors", stage: "user", outcome: "lost" },
  ] as const)(
    "awaits $action $stage quota $outcome before MFA or private SQL",
    async ({ action, stage, outcome }) => {
      const settlement = deferred<void>();
      const status = outcome === "denied" ? 429 : 503;
      const error =
        outcome === "denied" ? new RequestDenied(status) : new Error("synthetic dependency detail");
      if (stage === "user")
        seams.attempt.mockImplementationOnce(async () => {
          events.push("quota");
        });
      seams.attempt.mockImplementationOnce(async () => {
        events.push("quota-start");
        await settlement.promise;
        events.push("quota-denied");
        throw error;
      });
      let settled = false;
      const result = post(
        action,
        action === "admit" ? { code: "012345", factor_id: proof.factorId } : {},
      ).result.then((response) => {
        settled = true;
        return response;
      });
      const pendingEvents = [
        "auth",
        ...(stage === "user" ? ["quota", "identity"] : []),
        "quota-start",
      ];
      const quotaCalls = [
        [config, "mfa", csrf],
        ...(stage === "user" ? [[config, "mfa", userId]] : []),
      ];
      try {
        await vi.waitFor(() => expect(events).toContain("quota-start"));
        expect(events).toEqual(pendingEvents);
        expect(settled).toBe(false);
        expect(seams.attempt.mock.calls).toEqual(quotaCalls);
        if (stage === "csrf") expect(seams.identity).not.toHaveBeenCalled();
        else expect(seams.identity).toHaveBeenCalledExactlyOnceWith(auth);
        for (const seam of [
          seams.factors,
          seams.admissionTotp,
          seams.admit,
          seams.operation,
          seams.record,
          seams.stepUp,
          seams.revoke,
          seams.cancel,
          seams.discard,
          clearAuth,
          finish,
        ])
          expect(seam).not.toHaveBeenCalled();
      } finally {
        settlement.resolve();
      }
      const response = await result;
      expect(response.status).toBe(status);
      responseHeaders(response);
      expect(await response.json()).toEqual({
        ok: false,
        message:
          status === 429
            ? "Too many attempts. Wait before trying again."
            : "This operation is unavailable. No success is confirmed.",
      });
      expect(seams.attempt.mock.calls).toEqual(quotaCalls);
      if (stage === "csrf") expect(seams.identity).not.toHaveBeenCalled();
      else expect(seams.identity).toHaveBeenCalledExactlyOnceWith(auth);
      for (const seam of [
        seams.factors,
        seams.admissionTotp,
        seams.admit,
        seams.operation,
        seams.record,
        seams.stepUp,
        seams.revoke,
        seams.cancel,
        seams.discard,
        clearAuth,
        getSession,
        password,
        google,
        exchange,
      ])
        expect(seam).not.toHaveBeenCalled();
      expect(events).toEqual([...pendingEvents, "quota-denied", "finish"]);
      expect(finish).toHaveBeenCalledExactlyOnceWith(response);
      expect(response.cookies.getAll()).toEqual([]);
      expect(response.headers.has("set-cookie")).toBe(false);
      // Synthetic quota rejection does not establish distributed accounting or a refund/retry guarantee.
    },
  );

  it.each(["success", "denied", "lost"] as const)(
    "awaits own-factor listing %s without challenge, admission or cleanup",
    async (outcome) => {
      const settlement = deferred<void>();
      seams.factors.mockImplementationOnce(async () => {
        events.push("factors-start");
        await settlement.promise;
        events.push("factors-finished");
        if (outcome === "denied") throw new RequestDenied(403);
        if (outcome === "lost") throw new Error("synthetic dependency detail");
        return { factors: [{ id: proof.factorId }] };
      });
      let settled = false;
      const result = post("factors").result.then((response) => {
        settled = true;
        return response;
      });
      try {
        await vi.waitFor(() => expect(seams.factors).toHaveBeenCalledTimes(1));
        expect(events).toEqual(["auth", "quota", "identity", "quota", "factors-start"]);
        expect(settled).toBe(false);
        expect(finish).not.toHaveBeenCalled();
        for (const seam of [
          seams.admissionTotp,
          seams.admit,
          seams.operation,
          seams.record,
          seams.stepUp,
          seams.revoke,
          seams.cancel,
          seams.discard,
          clearAuth,
        ])
          expect(seam).not.toHaveBeenCalled();
      } finally {
        settlement.resolve();
      }
      const response = await result;
      expect(response.status).toBe(outcome === "success" ? 200 : outcome === "denied" ? 403 : 503);
      responseHeaders(response);
      const body = await response.json();
      if (outcome === "success") {
        expect(body).toEqual({ ok: true, factors: [{ id: proof.factorId }] });
        expect(parseStaffSuccess("factors", body)).toEqual(body);
      } else
        expect(body).toEqual({
          ok: false,
          message:
            outcome === "lost"
              ? "This operation is unavailable. No success is confirmed."
              : "This request could not be accepted. Check your sign-in or request a new form.",
        });
      expect(seams.attempt.mock.calls).toEqual([
        [config, "mfa", csrf],
        [config, "mfa", userId],
      ]);
      expect(seams.identity).toHaveBeenCalledExactlyOnceWith(auth);
      expect(seams.factors).toHaveBeenCalledExactlyOnceWith(auth, before);
      for (const seam of [
        seams.admissionTotp,
        seams.admit,
        seams.operation,
        seams.record,
        seams.stepUp,
        seams.revoke,
        seams.cancel,
        seams.discard,
        clearAuth,
        getSession,
        password,
        google,
        exchange,
      ])
        expect(seam).not.toHaveBeenCalled();
      expect(events).toEqual([
        "auth",
        "quota",
        "identity",
        "quota",
        "factors-start",
        "factors-finished",
        "finish",
      ]);
      expect(finish).toHaveBeenCalledExactlyOnceWith(response);
      expect(response.cookies.getAll()).toEqual([]);
      expect(response.headers.has("set-cookie")).toBe(false);
      // Listing selected IDs grants no authority; these seams do not prove real provider or browser behavior.
    },
  );

  it("lists own verified-factor choices after signed identity and quotas without SQL or a challenge", async () => {
    const response = await post("factors").result;
    expect(response.status).toBe(200);
    expect(parseStaffSuccess("factors", await response.json())).toEqual({
      ok: true,
      factors: [{ id: proof.factorId }],
    });
    expect(seams.factors).toHaveBeenCalledExactlyOnceWith(auth, before);
    expect(events).toEqual(["auth", "quota", "identity", "quota", "factors", "finish"]);
    for (const seam of [
      seams.admissionTotp,
      seams.stepUp,
      seams.admit,
      seams.record,
      seams.operation,
      seams.cancel,
      seams.revoke,
    ])
      expect(seam).not.toHaveBeenCalled();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.cookies.get(staffCookieName(config, "session"))).toBeUndefined();
  });

  it("denies factor-list identity or provider failures without private SQL", async () => {
    seams.identity.mockRejectedValueOnce(new RequestDenied(401));
    await denied(post("factors").result, 401);
    expect(seams.factors).not.toHaveBeenCalled();
    seams.factors.mockRejectedValueOnce(new RequestDenied(403));
    await denied(post("factors").result, 403);
    expect(seams.operation).not.toHaveBeenCalled();
    expect(seams.admit).not.toHaveBeenCalled();
  });

  it("rejects malformed selected IDs and browser-supplied challenges before verification", async () => {
    await denied(post("admit", { code: "012345", factor_id: "invalid" }).result, 400);
    await denied(
      post("admit", { code: "012345", factor_id: proof.factorId, challenge_id: proof.challengeId })
        .result,
      400,
    );
    expect(seams.admissionTotp).not.toHaveBeenCalled();
    expect(seams.admit).not.toHaveBeenCalled();
  });

  it("uses the refreshed admission identity before issuing the private handle", async () => {
    const { response } = await success(
      post("admit", { code: "012345", factor_id: proof.factorId }).result,
      "admit",
    );
    expect(seams.attempt.mock.calls).toEqual([
      [config, "mfa", csrf],
      [config, "mfa", userId],
    ]);
    expect(seams.admissionTotp).toHaveBeenCalledExactlyOnceWith(
      auth,
      before,
      "012345",
      proof.factorId,
    );
    expect(seams.admit).toHaveBeenCalledExactlyOnceWith(config, refreshed);
    expect(events).toEqual([
      "auth",
      "quota",
      "identity",
      "quota",
      "admission-totp",
      "admit",
      "finish",
    ]);
    expect(cookie(response, "session")).toMatchObject({ value: handle, maxAge: 600 });
    expect(validCsrfToken(cookie(response, "csrf").value, config.csrfSecret)).toBe(true);
    expect(seams.revoke).not.toHaveBeenCalled();
  });

  it.each(["totp", "admission"] as const)(
    "waits for admission %s settlement before publishing the private handle",
    async (stage) => {
      const settlement = deferred<void>();
      if (stage === "totp")
        seams.admissionTotp.mockImplementationOnce(async () => {
          events.push("totp-start");
          await settlement.promise;
          events.push("totp-finished");
          return refreshed;
        });
      else
        seams.admit.mockImplementationOnce(async () => {
          events.push("admission-start");
          await settlement.promise;
          events.push("admission-finished");
          return { handle, sessionId: currentId, expiresAt: new Date(now + 600_000) };
        });
      let settled = false;
      const result = post("admit", { code: "012345", factor_id: proof.factorId }).result.then(
        (response) => {
          settled = true;
          return response;
        },
      );
      const pendingEvents = [
        "auth",
        "quota",
        "identity",
        "quota",
        ...(stage === "totp" ? ["totp-start"] : ["admission-totp", "admission-start"]),
      ];
      try {
        await vi.waitFor(() => expect(events).toContain(`${stage}-start`));
        expect(events).toEqual(pendingEvents);
        expect(settled).toBe(false);
        expect(seams.admissionTotp).toHaveBeenCalledExactlyOnceWith(
          auth,
          before,
          "012345",
          proof.factorId,
        );
        if (stage === "totp") expect(seams.admit).not.toHaveBeenCalled();
        else expect(seams.admit).toHaveBeenCalledExactlyOnceWith(config, refreshed);
        for (const seam of [
          finish,
          clearAuth,
          seams.discard,
          seams.revoke,
          seams.cancel,
          seams.operation,
          seams.record,
          seams.stepUp,
        ])
          expect(seam).not.toHaveBeenCalled();
      } finally {
        settlement.resolve();
      }
      const { response, body } = await success(result, "admit");
      expect(body).toEqual({ ok: true, next: "/" });
      expect(seams.attempt.mock.calls).toEqual([
        [config, "mfa", csrf],
        [config, "mfa", userId],
      ]);
      expect(seams.identity).toHaveBeenCalledExactlyOnceWith(auth);
      expect(seams.admit).toHaveBeenCalledExactlyOnceWith(config, refreshed);
      expect(events).toEqual([
        ...pendingEvents,
        `${stage}-finished`,
        ...(stage === "totp" ? ["admit"] : []),
        "finish",
      ]);
      expect(finish).toHaveBeenCalledExactlyOnceWith(response);
      expect(cookie(response, "session")).toMatchObject({ value: handle, maxAge: 600 });
      const rotated = cookie(response, "csrf").value;
      expect(validCsrfToken(rotated, config.csrfSecret)).toBe(true);
      expect(rotated).not.toBe(csrf);
      expect(
        response.cookies
          .getAll()
          .map(({ name }) => name)
          .sort(),
      ).toEqual([staffCookieName(config, "session"), staffCookieName(config, "csrf")].sort());
      for (const seam of [
        clearAuth,
        seams.discard,
        seams.revoke,
        seams.cancel,
        seams.operation,
        seams.record,
        seams.stepUp,
        seams.factors,
        getSession,
        password,
        google,
        exchange,
      ])
        expect(seam).not.toHaveBeenCalled();
      // Settlement of these synthetic seams is not actual MFA, SQL COMMIT or SDK/browser-cookie evidence.
    },
  );

  it.each([
    { stage: "totp", outcome: "denied" },
    { stage: "totp", outcome: "lost" },
    { stage: "admission", outcome: "denied" },
    { stage: "admission", outcome: "lost" },
  ] as const)(
    "awaits admission $stage $outcome without publishing success or attempting cleanup",
    async ({ stage, outcome }) => {
      const settlement = deferred<void>();
      const status = stage === "totp" && outcome === "denied" ? 403 : 503;
      const error =
        outcome === "denied" ? new RequestDenied(status) : new Error("synthetic dependency detail");
      const reject = async () => {
        events.push(`${stage}-start`);
        await settlement.promise;
        events.push(`${stage}-denied`);
        throw error;
      };
      if (stage === "totp") seams.admissionTotp.mockImplementationOnce(reject);
      else seams.admit.mockImplementationOnce(reject);
      let settled = false;
      const result = post("admit", { code: "012345", factor_id: proof.factorId }).result.then(
        (response) => {
          settled = true;
          return response;
        },
      );
      const pendingEvents = [
        "auth",
        "quota",
        "identity",
        "quota",
        ...(stage === "totp" ? ["totp-start"] : ["admission-totp", "admission-start"]),
      ];
      try {
        await vi.waitFor(() => expect(events).toContain(`${stage}-start`));
        expect(events).toEqual(pendingEvents);
        expect(settled).toBe(false);
        expect(seams.admissionTotp).toHaveBeenCalledExactlyOnceWith(
          auth,
          before,
          "012345",
          proof.factorId,
        );
        if (stage === "totp") expect(seams.admit).not.toHaveBeenCalled();
        else expect(seams.admit).toHaveBeenCalledExactlyOnceWith(config, refreshed);
        for (const seam of [
          finish,
          clearAuth,
          seams.discard,
          seams.revoke,
          seams.cancel,
          seams.operation,
          seams.record,
          seams.stepUp,
        ])
          expect(seam).not.toHaveBeenCalled();
      } finally {
        settlement.resolve();
      }
      const response = await result;
      expect(response.status).toBe(status);
      responseHeaders(response);
      expect(await response.json()).toEqual({
        ok: false,
        message:
          status === 503
            ? "This operation is unavailable. No success is confirmed."
            : "This request could not be accepted. Check your sign-in or request a new form.",
      });
      expect(seams.attempt.mock.calls).toEqual([
        [config, "mfa", csrf],
        [config, "mfa", userId],
      ]);
      expect(seams.identity).toHaveBeenCalledExactlyOnceWith(auth);
      expect(seams.admissionTotp).toHaveBeenCalledTimes(1);
      if (stage === "totp") expect(seams.admit).not.toHaveBeenCalled();
      else expect(seams.admit).toHaveBeenCalledExactlyOnceWith(config, refreshed);
      for (const seam of [
        clearAuth,
        seams.discard,
        seams.revoke,
        seams.cancel,
        seams.operation,
        seams.record,
        seams.stepUp,
        seams.factors,
        getSession,
        password,
        google,
        exchange,
      ])
        expect(seam).not.toHaveBeenCalled();
      expect(events).toEqual([...pendingEvents, `${stage}-denied`, "finish"]);
      expect(finish).toHaveBeenCalledExactlyOnceWith(response);
      expect(response.cookies.getAll()).toEqual([]);
      expect(response.headers.has("set-cookie")).toBe(false);
      // A lost reply does not prove failed MFA, SQL rollback or safe retry; admission is not failed-login cleanup.
    },
  );

  it("reports a reused sign-in without issuing another handle or signing out automatically", async () => {
    seams.admit.mockRejectedValueOnce(new RequestDenied(409));
    const response = await post("admit", { code: "012345", factor_id: proof.factorId }).result;
    expect(response.status).toBe(409);
    responseHeaders(response);
    expect(await response.json()).toEqual({ ok: false, state: "sign_in_used" });
    expect(response.cookies.has(staffCookieName(config, "session"))).toBe(false);
    expect(seams.cancel).not.toHaveBeenCalled();
    expect(seams.revoke).not.toHaveBeenCalled();
  });

  it.each(["admit", "cancel"] as const)("refuses %s on an admitted browser", async (action) => {
    await denied(
      post(action, action === "admit" ? { code: "012345", factor_id: proof.factorId } : {}, {
        cookies: { [staffCookieName(config, "session")]: handle },
      }).result,
      409,
    );
    expect(seams.admissionTotp).not.toHaveBeenCalled();
    expect(seams.admit).not.toHaveBeenCalled();
    expect(seams.cancel).not.toHaveBeenCalled();
  });

  it.each(["acknowledged", "rejected", "lost"] as const)(
    "handles pre-admission cancellation %s without retry",
    async (variant) => {
      if (variant === "lost")
        seams.cancel.mockRejectedValueOnce(new Error("synthetic dependency detail"));
      else seams.cancel.mockResolvedValueOnce({ acknowledged: variant === "acknowledged" });
      const result = post("cancel").result;
      if (variant === "acknowledged") {
        const { response } = await success(result, "cancel");
        cookie(response, "oauth", true);
        expect(clearAuth).toHaveBeenCalledTimes(1);
      } else {
        await denied(result, 503);
        expect(clearAuth).not.toHaveBeenCalled();
      }
      expect(seams.cancel).toHaveBeenCalledExactlyOnceWith(auth, before);
      expect(seams.operation).not.toHaveBeenCalled();
      expect(seams.revoke).not.toHaveBeenCalled();
    },
  );

  it("awaits pre-admission provider acknowledgement before cookie cleanup and response publication", async () => {
    const cancellation = deferred<{ acknowledged: boolean }>();
    seams.cancel.mockImplementationOnce(async () => {
      events.push("cancel-start");
      const result = await cancellation.promise;
      events.push("cancel-finished");
      return result;
    });
    let settled = false;
    const operation = post("cancel").result.then((response) => {
      settled = true;
      return response;
    });
    try {
      await vi.waitFor(() => expect(seams.cancel).toHaveBeenCalledTimes(1));
      expect(settled).toBe(false);
      expect(clearAuth).not.toHaveBeenCalled();
      expect(finish).not.toHaveBeenCalled();
      expect(seams.operation).not.toHaveBeenCalled();
      expect(seams.discard).not.toHaveBeenCalled();
    } finally {
      cancellation.resolve({ acknowledged: true });
    }
    const { response } = await success(operation, "cancel");
    expect(events).toEqual([
      "auth",
      "quota",
      "identity",
      "cancel-start",
      "cancel-finished",
      "clear-auth",
      "finish",
    ]);
    expect(seams.cancel).toHaveBeenCalledExactlyOnceWith(auth, before);
    cookie(response, "oauth", true);
    expect(validCsrfToken(cookie(response, "csrf").value, config.csrfSecret)).toBe(true);
    expect(seams.revoke).not.toHaveBeenCalled();
    // Synthetic acknowledgement/finish ordering is not provider or SDK-cookie evidence.
  });

  it.each(["quota", "identity"] as const)(
    "denies pre-admission cancellation at %s without provider cleanup",
    async (stage) => {
      const error = new RequestDenied(stage === "quota" ? 429 : 401);
      if (stage === "quota") seams.attempt.mockRejectedValueOnce(error);
      else seams.identity.mockRejectedValueOnce(error);
      const response = await denied(post("cancel").result, error.status);
      expect(seams.cancel).not.toHaveBeenCalled();
      expect(seams.revoke).not.toHaveBeenCalled();
      expect(seams.discard).not.toHaveBeenCalled();
      expect(seams.operation).not.toHaveBeenCalled();
      expect(clearAuth).not.toHaveBeenCalled();
      expect(response.cookies.getAll()).toEqual([]);
      if (stage === "quota") expect(seams.identity).not.toHaveBeenCalled();
    },
  );

  it.each([
    { action: "admit", outcome: "denied" },
    { action: "admit", outcome: "lost" },
    { action: "factors", outcome: "denied" },
    { action: "factors", outcome: "lost" },
    { action: "cancel", outcome: "denied" },
    { action: "cancel", outcome: "lost" },
    { action: "sessions", outcome: "denied" },
    { action: "sessions", outcome: "lost" },
  ] as const)(
    "awaits $action live-identity $outcome before downstream authority or cleanup",
    async ({ action, outcome }) => {
      const settlement = deferred<void>();
      const status = outcome === "denied" ? 401 : 503;
      const error =
        outcome === "denied" ? new RequestDenied(status) : new Error("synthetic dependency detail");
      seams.identity.mockImplementationOnce(async () => {
        events.push("identity-start");
        await settlement.promise;
        events.push("identity-denied");
        throw error;
      });
      const operation =
        action === "sessions"
          ? sessions({ kind: "list" }).result
          : post(action, action === "admit" ? { code: "012345", factor_id: proof.factorId } : {})
              .result;
      let settled = false;
      const result = operation.then((response) => {
        settled = true;
        return response;
      });
      const quotaKind = action === "admit" || action === "factors" ? "mfa" : "session";
      try {
        await vi.waitFor(() => expect(events).toContain("identity-start"));
        expect(events).toEqual(["auth", "quota", "identity-start"]);
        expect(settled).toBe(false);
        expect(seams.attempt).toHaveBeenCalledExactlyOnceWith(config, quotaKind, csrf);
        expect(seams.identity).toHaveBeenCalledExactlyOnceWith(auth);
        for (const seam of [
          seams.factors,
          seams.admissionTotp,
          seams.admit,
          seams.operation,
          seams.record,
          seams.stepUp,
          seams.revoke,
          seams.cancel,
          seams.discard,
          clearAuth,
          finish,
        ])
          expect(seam).not.toHaveBeenCalled();
      } finally {
        settlement.resolve();
      }
      const response = await result;
      expect(response.status).toBe(status);
      responseHeaders(response);
      expect(await response.json()).toEqual({
        ok: false,
        message:
          status === 503
            ? "This operation is unavailable. No success is confirmed."
            : "This request could not be accepted. Check your sign-in or request a new form.",
      });
      expect(seams.attempt).toHaveBeenCalledExactlyOnceWith(config, quotaKind, csrf);
      expect(seams.identity).toHaveBeenCalledExactlyOnceWith(auth);
      for (const seam of [
        seams.factors,
        seams.admissionTotp,
        seams.admit,
        seams.operation,
        seams.record,
        seams.stepUp,
        seams.revoke,
        seams.cancel,
        seams.discard,
        clearAuth,
        getSession,
        password,
        google,
        exchange,
      ])
        expect(seam).not.toHaveBeenCalled();
      expect(events).toEqual(["auth", "quota", "identity-start", "identity-denied", "finish"]);
      expect(finish).toHaveBeenCalledExactlyOnceWith(response);
      expect(response.cookies.getAll()).toEqual([]);
      expect(response.headers.has("set-cookie")).toBe(false);
      // These failure gates are not credential recovery, stale-private-cookie recovery or provider-state evidence.
    },
  );

  it.each(["success", "denied", "lost"] as const)(
    "awaits session-list $outcome without mutation, step-up or provider cleanup",
    async (outcome) => {
      const settlement = deferred<void>();
      seams.operation.mockImplementationOnce(async () => {
        events.push("list-start");
        await settlement.promise;
        events.push("list-finished");
        if (outcome === "denied") throw new RequestDenied(403);
        if (outcome === "lost") throw new Error("synthetic dependency detail");
        return projection;
      });
      let settled = false;
      const result = sessions({ kind: "list" }).result.then((response) => {
        settled = true;
        return response;
      });
      try {
        await vi.waitFor(() => expect(events).toContain("list-start"));
        expect(events).toEqual(["auth", "quota", "identity", "quota", "list-start"]);
        expect(settled).toBe(false);
        expect(seams.operation).toHaveBeenCalledExactlyOnceWith(config, before, handle, {
          kind: "list",
        });
        for (const seam of [
          seams.stepUp,
          seams.record,
          seams.admit,
          seams.revoke,
          seams.cancel,
          seams.discard,
          clearAuth,
          finish,
        ])
          expect(seam).not.toHaveBeenCalled();
      } finally {
        settlement.resolve();
      }
      const response = await result;
      expect(response.status).toBe(outcome === "success" ? 200 : outcome === "denied" ? 403 : 503);
      responseHeaders(response);
      const body = await response.json();
      if (outcome === "success") {
        expect(body).toEqual({ ok: true, projection });
        expect(parseStaffSuccess("list", body)).toEqual(body);
      } else
        expect(body).toEqual({
          ok: false,
          message:
            outcome === "lost"
              ? "This operation is unavailable. No success is confirmed."
              : "This request could not be accepted. Check your sign-in or request a new form.",
        });
      expect(seams.attempt.mock.calls).toEqual([
        [config, "session", csrf],
        [config, "session", privateHandleDigest(handle)],
      ]);
      expect(seams.identity).toHaveBeenCalledExactlyOnceWith(auth);
      expect(seams.operation).toHaveBeenCalledExactlyOnceWith(config, before, handle, {
        kind: "list",
      });
      for (const seam of [
        seams.stepUp,
        seams.record,
        seams.admit,
        seams.admissionTotp,
        seams.factors,
        seams.revoke,
        seams.cancel,
        seams.discard,
        clearAuth,
        getSession,
        password,
        google,
        exchange,
      ])
        expect(seam).not.toHaveBeenCalled();
      expect(events).toEqual([
        "auth",
        "quota",
        "identity",
        "quota",
        "list-start",
        "list-finished",
        "finish",
      ]);
      expect(finish).toHaveBeenCalledExactlyOnceWith(response);
      expect(response.cookies.getAll()).toEqual([]);
      expect(response.headers.has("set-cookie")).toBe(false);
      // Synthetic read settlement is not SQL/TLS/isolation evidence and cannot authorize stale-cookie recovery.
    },
  );

  it("lists only through the private handle and returns the selected strict projection", async () => {
    const { body, response } = await success(sessions({ kind: "list" }).result, "list");
    expect(body).toEqual({ ok: true, projection });
    expect(seams.operation).toHaveBeenCalledExactlyOnceWith(config, before, handle, {
      kind: "list",
    });
    expect(seams.attempt.mock.calls).toEqual([
      [config, "session", csrf],
      [config, "session", privateHandleDigest(handle)],
    ]);
    expect(seams.stepUp).not.toHaveBeenCalled();
    expect(seams.revoke).not.toHaveBeenCalled();
    expect(response.cookies.getAll()).toEqual([]);
  });

  it.each([undefined, "invalid"])(
    "denies missing/invalid private handle %# before session operations",
    async (value) => {
      await denied(
        post(
          "sessions",
          { kind: "list" },
          {
            cookies:
              value === undefined
                ? {}
                : {
                    [staffCookieName(config, "session")]: value,
                  },
          },
        ).result,
        401,
      );
      expect(seams.operation).not.toHaveBeenCalled();
      expect(seams.stepUp).not.toHaveBeenCalled();
      expect(seams.revoke).not.toHaveBeenCalled();
    },
  );

  it("records step-up then revokes a noncurrent session without provider work or cookie expiry", async () => {
    const command: StaffSessionCommand = { kind: "revoke", sessionId: otherId };
    const { body, response } = await success(sessions(command).result, "revoke");
    expect(seams.stepUp).toHaveBeenCalledExactlyOnceWith(
      auth,
      before,
      privateHandleDigest(handle),
      command,
      "012345",
      proof.factorId,
    );
    expect(seams.record).toHaveBeenCalledExactlyOnceWith(config, proof);
    expect(seams.operation.mock.calls).toEqual([
      [config, before, handle, { kind: "list" }],
      [config, refreshed, handle, command],
    ]);
    expect(events).toEqual([
      "auth",
      "quota",
      "identity",
      "quota",
      "list",
      "step-up",
      "record",
      "revoke",
      "finish",
    ]);
    expect(body.providerAcknowledged).toBeNull();
    expect(body).not.toHaveProperty("next");
    expect(seams.revoke).not.toHaveBeenCalled();
    expect(clearAuth).not.toHaveBeenCalled();
    expect(response.cookies.getAll()).toEqual([]);
  });

  it.each([
    { command: { kind: "logout" } as StaffSessionCommand, scope: "local", selected: before },
    {
      command: { kind: "revoke", sessionId: currentId } as StaffSessionCommand,
      scope: "local",
      selected: refreshed,
    },
    {
      command: { kind: "revoke_all" } as StaffSessionCommand,
      scope: "global",
      selected: refreshed,
    },
  ])(
    "waits for the $command.kind dependency to finish before $scope provider revocation",
    async ({ command, scope, selected }) => {
      const recording = deferred<void>();
      const mutation = deferred<null>();
      const boundProof: StaffStepUpProof = {
        ...proof,
        operation: command.kind === "revoke_all" ? "sessions.revoke_all" : "sessions.revoke",
        target: command.kind === "revoke_all" ? userId : currentId,
      };
      seams.stepUp.mockResolvedValueOnce(boundProof);
      seams.record.mockImplementationOnce(async () => {
        events.push("record-start");
        await recording.promise;
        events.push("record-finished");
      });
      seams.operation.mockImplementation(async (_config, _identity, _handle, operation) => {
        if (operation.kind === "list") return projection;
        events.push("mutation-start");
        const result = await mutation.promise;
        events.push("mutation-finished");
        return result;
      });
      const operation = sessions(command).result;
      if (command.kind !== "logout") {
        await vi.waitFor(() => expect(seams.record).toHaveBeenCalledTimes(1));
        expect(events).not.toContain("mutation-start");
        expect(seams.revoke).not.toHaveBeenCalled();
        recording.resolve();
      }
      await vi.waitFor(() => expect(events).toContain("mutation-start"));
      expect(seams.revoke).not.toHaveBeenCalled();
      mutation.resolve(null);
      const { body, response } = await success(operation, command.kind);
      expect(seams.operation.mock.calls.at(-1)).toEqual([config, selected, handle, command]);
      expect(seams.revoke).toHaveBeenCalledExactlyOnceWith(auth, selected, scope);
      expect(events.indexOf("mutation-finished")).toBeLessThan(events.indexOf("provider"));
      expect(clearAuth).toHaveBeenCalledTimes(1);
      expect(body).toMatchObject({
        privateRevoked: true,
        providerAcknowledged: true,
        next: "/login",
      });
      cookie(response, "session", true);
      cookie(response, "oauth", true);
      expect(validCsrfToken(cookie(response, "csrf").value, config.csrfSecret)).toBe(true);
      if (command.kind === "logout") expect(seams.record).not.toHaveBeenCalled();
      else expect(seams.record).toHaveBeenCalledExactlyOnceWith(config, boundProof);
      // Waiting here proves only dependency ordering, not actual SQL COMMIT/close.
    },
  );

  it.each([
    { kind: "logout", outcome: "rejected" },
    { kind: "logout", outcome: "lost" },
    { kind: "revoke_all", outcome: "rejected" },
    { kind: "revoke_all", outcome: "lost" },
  ] as const)(
    "preserves $kind private-only outcome after provider $outcome",
    async ({ kind, outcome }) => {
      if (outcome === "lost")
        seams.revoke.mockRejectedValueOnce(new Error("synthetic dependency detail"));
      else seams.revoke.mockResolvedValueOnce({ acknowledged: false });
      const { body, response } = await success(sessions({ kind }).result, kind);
      expect(body).toMatchObject({
        privateRevoked: true,
        providerAcknowledged: false,
        next: "/mfa",
      });
      expect(clearAuth).not.toHaveBeenCalled();
      expect(seams.revoke).toHaveBeenCalledTimes(1);
      expect(seams.operation).toHaveBeenCalledTimes(1);
      cookie(response, "session", true);
      cookie(response, "oauth", true);
      expect(validCsrfToken(cookie(response, "csrf").value, config.csrfSecret)).toBe(true);
    },
  );

  it.each(["quota", "identity", "proof", "record", "mutation"] as const)(
    "stops downstream work on %s denial without retry",
    async (stage) => {
      const error = new RequestDenied(stage === "quota" ? 429 : stage === "identity" ? 401 : 503);
      if (stage === "quota") seams.attempt.mockRejectedValueOnce(error);
      if (stage === "identity") seams.identity.mockRejectedValueOnce(error);
      if (stage === "proof") seams.stepUp.mockRejectedValueOnce(error);
      if (stage === "record") seams.record.mockRejectedValueOnce(error);
      if (stage === "mutation") seams.operation.mockRejectedValueOnce(error);
      await denied(sessions({ kind: "revoke_all" }).result, error.status);
      expect(seams.revoke).not.toHaveBeenCalled();
      expect(clearAuth).not.toHaveBeenCalled();
      if (stage !== "mutation") expect(seams.operation).not.toHaveBeenCalled();
      else expect(seams.operation).toHaveBeenCalledTimes(1);
      if (stage === "quota" || stage === "identity" || stage === "proof")
        expect(seams.record).not.toHaveBeenCalled();
      else expect(seams.record).toHaveBeenCalledTimes(1);
      expect(finish).toHaveBeenCalledTimes(1);
    },
  );

  // Real session forms/HTTP contracts; synthetic operation/provider settlement only.
  // Authored, NOT RUN: rejection can follow an applied mutation, so no rollback is claimed.
  it.each([403, 503])(
    "stops single-session revocation after target lookup denial %s without proof or mutation",
    async (status) => {
      seams.operation.mockImplementationOnce(async () => {
        events.push("lookup-denied");
        throw status === 403 ? new RequestDenied(403) : new Error("synthetic dependency detail");
      });
      const response = await denied(
        sessions({ kind: "revoke", sessionId: currentId }).result,
        status,
      );
      expect(seams.operation).toHaveBeenCalledExactlyOnceWith(config, before, handle, {
        kind: "list",
      });
      for (const seam of [
        seams.stepUp,
        seams.record,
        seams.revoke,
        seams.cancel,
        seams.discard,
        clearAuth,
      ])
        expect(seam).not.toHaveBeenCalled();
      expect(events).toEqual(["auth", "quota", "identity", "quota", "lookup-denied", "finish"]);
      expect(finish).toHaveBeenCalledTimes(1);
      expect(response.cookies.getAll()).toEqual([]);
      expect(response.headers.has("set-cookie")).toBe(false);
    },
  );

  // Single-revoke denial after lookup is distinct from the revoke-all stage cases above.
  it.each([
    { target: "current", sessionId: currentId, stage: "proof", outcome: "denied" },
    { target: "current", sessionId: currentId, stage: "proof", outcome: "lost" },
    { target: "noncurrent", sessionId: otherId, stage: "proof", outcome: "denied" },
    { target: "noncurrent", sessionId: otherId, stage: "proof", outcome: "lost" },
    { target: "current", sessionId: currentId, stage: "record", outcome: "denied" },
    { target: "current", sessionId: currentId, stage: "record", outcome: "lost" },
    { target: "noncurrent", sessionId: otherId, stage: "record", outcome: "denied" },
    { target: "noncurrent", sessionId: otherId, stage: "record", outcome: "lost" },
  ] as const)(
    "awaits $target single-revoke $stage $outcome after lookup without mutation or cleanup",
    async ({ sessionId, stage, outcome }) => {
      const command: StaffSessionCommand = { kind: "revoke", sessionId };
      const boundProof: StaffStepUpProof = { ...proof, target: sessionId };
      const settlement = deferred<void>();
      const status = outcome === "denied" && stage === "proof" ? 403 : 503;
      const error =
        outcome === "denied" ? new RequestDenied(status) : new Error("synthetic dependency detail");
      seams.stepUp.mockImplementationOnce(async () => {
        events.push(stage === "proof" ? "proof-start" : "step-up");
        if (stage === "proof") {
          await settlement.promise;
          events.push("proof-denied");
          throw error;
        }
        return boundProof;
      });
      if (stage === "record")
        seams.record.mockImplementationOnce(async () => {
          events.push("record-start");
          await settlement.promise;
          events.push("record-denied");
          throw error;
        });
      const result = sessions(command).result;
      const pendingEvents = [
        "auth",
        "quota",
        "identity",
        "quota",
        "list",
        ...(stage === "proof" ? ["proof-start"] : ["step-up", "record-start"]),
      ];
      try {
        await vi.waitFor(() => expect(events).toContain(`${stage}-start`));
        expect(events).toEqual(pendingEvents);
        expect(seams.operation).toHaveBeenCalledExactlyOnceWith(config, before, handle, {
          kind: "list",
        });
        expect(seams.stepUp).toHaveBeenCalledExactlyOnceWith(
          auth,
          before,
          privateHandleDigest(handle),
          command,
          "012345",
          proof.factorId,
        );
        if (stage === "proof") expect(seams.record).not.toHaveBeenCalled();
        else expect(seams.record).toHaveBeenCalledExactlyOnceWith(config, boundProof);
        for (const seam of [seams.revoke, seams.cancel, seams.discard, clearAuth, finish])
          expect(seam).not.toHaveBeenCalled();
      } finally {
        settlement.resolve();
      }
      const response = await result;
      expect(response.status).toBe(status);
      responseHeaders(response);
      expect(await response.json()).toEqual({
        ok: false,
        message:
          status === 503
            ? "This operation is unavailable. No success is confirmed."
            : "This request could not be accepted. Check your sign-in or request a new form.",
      });
      expect(seams.attempt.mock.calls).toEqual([
        [config, "session", csrf],
        [config, "session", privateHandleDigest(handle)],
      ]);
      expect(seams.identity).toHaveBeenCalledExactlyOnceWith(auth);
      expect(seams.operation).toHaveBeenCalledExactlyOnceWith(config, before, handle, {
        kind: "list",
      });
      expect(seams.stepUp).toHaveBeenCalledTimes(1);
      if (stage === "proof") expect(seams.record).not.toHaveBeenCalled();
      else expect(seams.record).toHaveBeenCalledExactlyOnceWith(config, boundProof);
      for (const seam of [
        seams.revoke,
        seams.cancel,
        seams.discard,
        seams.admit,
        seams.admissionTotp,
        seams.factors,
        clearAuth,
        getSession,
        password,
        google,
        exchange,
      ])
        expect(seam).not.toHaveBeenCalled();
      expect(finish).toHaveBeenCalledExactlyOnceWith(response);
      expect(events).toEqual([...pendingEvents, `${stage}-denied`, "finish"]);
      expect(response.cookies.getAll()).toEqual([]);
      expect(response.headers.has("set-cookie")).toBe(false);
      // Failed/lost recording can have consumed a proof or persisted its receipt: no rollback or retry is claimed.
      // Synthetic finish/cookies do not establish unchanged SDK/browser state or actual provider/SQL outcomes.
    },
  );

  it("denies the handle-bound quota after identity without lookup, proof, mutation or cleanup", async () => {
    seams.attempt.mockImplementationOnce(async () => {
      events.push("quota");
    });
    seams.attempt.mockImplementationOnce(async () => {
      events.push("handle-quota-denied");
      throw new RequestDenied(429);
    });
    const response = await denied(sessions({ kind: "revoke", sessionId: currentId }).result, 429);
    expect(seams.attempt.mock.calls).toEqual([
      [config, "session", csrf],
      [config, "session", privateHandleDigest(handle)],
    ]);
    expect(seams.identity).toHaveBeenCalledExactlyOnceWith(auth);
    for (const seam of [
      seams.operation,
      seams.stepUp,
      seams.record,
      seams.revoke,
      seams.cancel,
      seams.discard,
      clearAuth,
    ])
      expect(seam).not.toHaveBeenCalled();
    expect(events).toEqual(["auth", "quota", "identity", "handle-quota-denied", "finish"]);
    expect(finish).toHaveBeenCalledTimes(1);
    expect(response.cookies.getAll()).toEqual([]);
    expect(response.headers.has("set-cookie")).toBe(false);
  });

  it("waits for the safe current-session lookup before step-up and uses its result for provider scope", async () => {
    const started = deferred<void>();
    const lookup = deferred<typeof projection>();
    const command: StaffSessionCommand = { kind: "revoke", sessionId: otherId };
    seams.operation.mockImplementationOnce(async () => {
      events.push("lookup-start");
      started.resolve();
      return lookup.promise;
    });
    const result = sessions(command).result;
    await started.promise;
    for (const seam of [seams.stepUp, seams.record, seams.revoke, clearAuth, finish])
      expect(seam).not.toHaveBeenCalled();
    expect(seams.operation).toHaveBeenCalledExactlyOnceWith(config, before, handle, {
      kind: "list",
    });
    // The requested target is current in this server projection, not the default fixture.
    lookup.resolve({ ...projection, current_session_id: otherId });
    const { body, response } = await success(result, "revoke");
    expect(seams.stepUp).toHaveBeenCalledExactlyOnceWith(
      auth,
      before,
      privateHandleDigest(handle),
      command,
      "012345",
      proof.factorId,
    );
    expect(seams.record).toHaveBeenCalledExactlyOnceWith(config, proof);
    expect(seams.operation.mock.calls).toEqual([
      [config, before, handle, { kind: "list" }],
      [config, refreshed, handle, command],
    ]);
    expect(seams.revoke).toHaveBeenCalledExactlyOnceWith(auth, refreshed, "local");
    expect(events).toEqual([
      "auth",
      "quota",
      "identity",
      "quota",
      "lookup-start",
      "step-up",
      "record",
      "revoke",
      "provider",
      "clear-auth",
      "finish",
    ]);
    expect(body).toMatchObject({
      privateRevoked: true,
      providerAcknowledged: true,
      next: "/login",
    });
    cookie(response, "session", true);
    cookie(response, "oauth", true);
  });

  it.each(["acknowledged", "rejected", "lost"] as const)(
    "keeps current-session revoke pending until provider %s settles",
    async (outcome) => {
      const started = deferred<void>();
      const settlement = deferred<void>();
      const command: StaffSessionCommand = { kind: "revoke", sessionId: currentId };
      const boundProof: StaffStepUpProof = { ...proof, target: currentId };
      seams.stepUp.mockImplementationOnce(async () => {
        events.push("step-up");
        return boundProof;
      });
      seams.revoke.mockImplementationOnce(async () => {
        events.push("provider-start");
        started.resolve();
        await settlement.promise;
        events.push("provider-settled");
        if (outcome === "lost") throw new Error("synthetic dependency detail");
        return { acknowledged: outcome === "acknowledged" };
      });
      const result = sessions(command).result;
      await started.promise;
      expect(seams.operation.mock.calls).toEqual([
        [config, before, handle, { kind: "list" }],
        [config, refreshed, handle, command],
      ]);
      expect(seams.record).toHaveBeenCalledExactlyOnceWith(config, boundProof);
      expect(events).toEqual([
        "auth",
        "quota",
        "identity",
        "quota",
        "list",
        "step-up",
        "record",
        "revoke",
        "provider-start",
      ]);
      expect(clearAuth).not.toHaveBeenCalled();
      expect(finish).not.toHaveBeenCalled();
      settlement.resolve();
      const { body, response } = await success(result, "revoke");
      const acknowledged = outcome === "acknowledged";
      expect(seams.revoke).toHaveBeenCalledExactlyOnceWith(auth, refreshed, "local");
      expect(seams.operation).toHaveBeenCalledTimes(2);
      expect(seams.stepUp).toHaveBeenCalledTimes(1);
      expect(clearAuth).toHaveBeenCalledTimes(acknowledged ? 1 : 0);
      expect(finish).toHaveBeenCalledTimes(1);
      expect(body).toEqual({
        ok: true,
        privateRevoked: true,
        providerAcknowledged: acknowledged,
        next: acknowledged ? "/login" : "/mfa",
        message: acknowledged
          ? "Private revocation committed and Auth acknowledged revocation."
          : "Private revocation committed. Auth revocation was not acknowledged; retry Auth sign-out on the MFA screen.",
      });
      cookie(response, "session", true);
      cookie(response, "oauth", true);
      expect(validCsrfToken(cookie(response, "csrf").value, config.csrfSecret)).toBe(true);
      expect(seams.cancel).not.toHaveBeenCalled();
      expect(seams.discard).not.toHaveBeenCalled();
      expect(events).toEqual([
        "auth",
        "quota",
        "identity",
        "quota",
        "list",
        "step-up",
        "record",
        "revoke",
        "provider-start",
        "provider-settled",
        ...(acknowledged ? ["clear-auth"] : []),
        "finish",
      ]);
    },
  );

  it.each([
    { kind: "logout" },
    { kind: "revoke", sessionId: currentId },
    { kind: "revoke", sessionId: otherId },
    { kind: "revoke_all" },
  ] as const)(
    "does not claim success, rollback or provider cleanup after an uncertain $kind mutation reply %#",
    async (command) => {
      const started = deferred<void>();
      const settlement = deferred<void>();
      seams.stepUp.mockResolvedValueOnce({
        ...proof,
        operation: command.kind === "revoke_all" ? "sessions.revoke_all" : "sessions.revoke",
        target:
          command.kind === "revoke_all"
            ? userId
            : command.kind === "revoke"
              ? command.sessionId
              : currentId,
      });
      seams.operation.mockImplementation(async (_config, _identity, _handle, operation) => {
        if (operation.kind === "list") {
          events.push("list");
          return projection;
        }
        events.push("mutation-start");
        started.resolve();
        await settlement.promise;
        // The synthetic reply is lost; actual database mutation outcome is unknown here.
        events.push("mutation-lost");
        throw new Error("synthetic dependency detail");
      });
      const result = sessions(command).result;
      await started.promise;
      expect(seams.revoke).not.toHaveBeenCalled();
      expect(clearAuth).not.toHaveBeenCalled();
      expect(finish).not.toHaveBeenCalled();
      settlement.resolve();
      const response = await result;
      expect(response.status).toBe(503);
      responseHeaders(response);
      expect(await response.json()).toEqual({
        ok: false,
        message: "This operation is unavailable. No success is confirmed.",
      });
      expect(seams.operation.mock.calls).toEqual(
        command.kind === "revoke"
          ? [
              [config, before, handle, { kind: "list" }],
              [config, refreshed, handle, command],
            ]
          : [[config, command.kind === "logout" ? before : refreshed, handle, command]],
      );
      expect(seams.stepUp).toHaveBeenCalledTimes(command.kind === "logout" ? 0 : 1);
      expect(seams.record).toHaveBeenCalledTimes(command.kind === "logout" ? 0 : 1);
      for (const seam of [seams.revoke, seams.cancel, seams.discard, clearAuth])
        expect(seam).not.toHaveBeenCalled();
      expect(finish).toHaveBeenCalledTimes(1);
      expect(response.cookies.getAll()).toEqual([]);
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(events.slice(-2)).toEqual(["mutation-lost", "finish"]);
    },
  );

  it("settles an independent logout while another request waits for provider acknowledgement", async () => {
    const otherHandle = "j".repeat(43);
    const otherIdentity: VerifiedStaffIdentity = Object.freeze({
      ...before,
      authSessionId: otherId,
    });
    const firstFinish = vi.fn((response: NextResponse) => response);
    const secondFinish = vi.fn((response: NextResponse) => response);
    const firstClear = vi.fn();
    const secondClear = vi.fn();
    const firstAuth = { ...auth, finish: firstFinish, clearAuthCookies: firstClear };
    const secondAuth = { ...auth, finish: secondFinish, clearAuthCookies: secondClear };
    seams.createAuth.mockReturnValueOnce(firstAuth).mockReturnValueOnce(secondAuth);
    seams.identity.mockImplementation(async (requestAuth) =>
      requestAuth === firstAuth ? before : otherIdentity,
    );
    const started = deferred<void>();
    const settlement = deferred<void>();
    seams.revoke.mockImplementation(async (requestAuth) => {
      if (requestAuth === firstAuth) {
        started.resolve();
        await settlement.promise;
        return { acknowledged: false };
      }
      return { acknowledged: true };
    });
    const first = sessions({ kind: "logout" }).result;
    await started.promise;
    expect(firstFinish).not.toHaveBeenCalled();
    expect(firstClear).not.toHaveBeenCalled();
    const second = post(
      "sessions",
      { kind: "logout" },
      { cookies: { [staffCookieName(config, "session")]: otherHandle } },
    ).result;
    const secondReply = await success(second, "logout");
    expect(secondReply.body).toMatchObject({
      privateRevoked: true,
      providerAcknowledged: true,
      next: "/login",
    });
    expect(secondFinish).toHaveBeenCalledTimes(1);
    expect(secondClear).toHaveBeenCalledTimes(1);
    expect(firstFinish).not.toHaveBeenCalled();
    expect(firstClear).not.toHaveBeenCalled();
    settlement.resolve();
    const firstReply = await success(first, "logout");
    expect(firstReply.body).toMatchObject({
      privateRevoked: true,
      providerAcknowledged: false,
      next: "/mfa",
    });
    expect(firstFinish).toHaveBeenCalledTimes(1);
    expect(firstClear).not.toHaveBeenCalled();
    expect(secondClear).toHaveBeenCalledTimes(1);
    expect(secondFinish).toHaveBeenCalledTimes(1);
    expect(seams.operation.mock.calls).toEqual([
      [config, before, handle, { kind: "logout" }],
      [config, otherIdentity, otherHandle, { kind: "logout" }],
    ]);
    expect(seams.revoke.mock.calls).toEqual([
      [firstAuth, before, "local"],
      [secondAuth, otherIdentity, "local"],
    ]);
    for (const response of [firstReply.response, secondReply.response]) {
      cookie(response, "session", true);
      cookie(response, "oauth", true);
      expect(validCsrfToken(cookie(response, "csrf").value, config.csrfSecret)).toBe(true);
    }
    for (const seam of [seams.stepUp, seams.record, seams.cancel, seams.discard, clearAuth, finish])
      expect(seam).not.toHaveBeenCalled();
    // Shared synthetic SDK fields/nonce are not actual adapter isolation or cross-tab serialization.
  });

  it.each(["password", "identity", "totp", "admission"] as const)(
    "denies failed %s dependency without issuing private cookies",
    async (stage) => {
      if (stage === "password")
        password.mockResolvedValueOnce({
          data: { session: null },
          error: new Error("synthetic dependency detail"),
        });
      if (stage === "identity") seams.tokenIdentity.mockRejectedValueOnce(new RequestDenied(401));
      if (stage === "totp") seams.admissionTotp.mockRejectedValueOnce(new RequestDenied(403));
      if (stage === "admission")
        seams.admit.mockRejectedValueOnce(new Error("synthetic dependency detail"));
      const initiation = stage === "password" || stage === "identity";
      const response = await denied(
        post(
          initiation ? "password" : "admit",
          initiation
            ? { email: "synthetic@example.invalid", password: "synthetic-only" }
            : { code: "012345", factor_id: proof.factorId },
        ).result,
        stage === "totp" ? 403 : stage === "admission" ? 503 : 401,
      );
      expect(response.cookies.getAll()).toEqual([]);
      if (stage !== "admission") expect(seams.admit).not.toHaveBeenCalled();
      else expect(seams.admit).toHaveBeenCalledTimes(1);
      if (stage === "password") expect(seams.tokenIdentity).not.toHaveBeenCalled();
      if (initiation) {
        expect(seams.identity).not.toHaveBeenCalled();
        if (stage === "identity")
          expect(seams.tokenIdentity).toHaveBeenCalledExactlyOnceWith(auth, passwordToken);
        expect(seams.discard).toHaveBeenCalledExactlyOnceWith(
          auth,
          stage === "identity" ? passwordToken : undefined,
        );
        expect(clearAuth).toHaveBeenCalledTimes(1);
      } else {
        expect(seams.discard).not.toHaveBeenCalled();
        expect(clearAuth).not.toHaveBeenCalled();
      }
      expect(seams.revoke).not.toHaveBeenCalled();
    },
  );

  it("hands off the callback GET without Auth work, then exchanges only on the explicit POST", async () => {
    const request = new NextRequest(
      `${config.appOrigin}/auth/callback?code=synthetic-code&sb_flow_id=${flowId}`,
      {
        headers: {
          host: new URL(config.appOrigin).host,
          cookie: `${pkceCookie.name}=${pkceCookie.value}; ${staffCookieName(config, "oauth")}=${newStaffOAuthBinding(flowId, pkceDigest, config, config.csrfSecret, now)}`,
        },
      },
    );
    const handoffResponse = await staffCallback(request);
    expect(handoffResponse.status).toBe(303);
    expect(handoffResponse.headers.get("location")).toBe(`${config.appOrigin}/auth/continue`);
    responseHeaders(handoffResponse);
    noExternalWork();
    expect(handoffResponse.cookies.getAll().map(({ name }) => name)).toEqual([
      staffCookieName(config, "oauth-handoff"),
    ]);
    const handoff = cookie(handoffResponse, "oauth-handoff");
    expect(handoff.maxAge).toBe(STAFF_HANDOFF_LIFETIME_SECONDS);
    const response = await callback({ handoff: handoff.value });
    await completedCallback(response);
    expect(exchange).toHaveBeenCalledExactlyOnceWith("synthetic-code", { flowId });
    expect(seams.attempt).toHaveBeenCalledExactlyOnceWith(config, "callback", flowId);
    expect(seams.consume).toHaveBeenCalledExactlyOnceWith(
      config,
      newStaffOAuthBinding(flowId, pkceDigest, config, config.csrfSecret, now),
      flowId,
    );
    expect(seams.tokenIdentity).toHaveBeenCalledExactlyOnceWith(auth, exchangeToken);
    expect(seams.identity).not.toHaveBeenCalled();
    expect(events).toEqual([
      "quota",
      "consume",
      "auth",
      "stored",
      "exchange",
      "identity",
      "finish",
    ]);
    cookie(response, "oauth", true);
    expect(validCsrfToken(cookie(response, "csrf").value, config.csrfSecret)).toBe(true);
    expect(seams.discard).not.toHaveBeenCalled();
    expect(clearAuth).not.toHaveBeenCalled();
    // finish is mocked: redirect no-store/SDK-cookie propagation is not asserted.
    // Replay and concurrency remain outside this happy-path subset.
  });

  describe("nonmutating provider-error callbacks (authored, NOT RUN)", () => {
    it.each([true, false])(
      "denies bound=%s provider errors without reflecting text or contacting dependencies",
      async (bound) => {
        const parameters = new URLSearchParams({
          error: "access_denied",
          error_code: "provider_denied",
          error_description: "<script>synthetic-private-detail</script>",
        });
        if (bound) parameters.set("sb_flow_id", flowId);
        const result = await providerFailure({ query: parameters.toString() });
        expect(await result.clone().text()).not.toContain("synthetic-private-detail");
        const response = await denied(Promise.resolve(result), 401);
        noExternalWork();
        expect(response.headers.has("set-cookie")).toBe(false);
        expect(response.cookies.getAll()).toEqual([]);
        expect(finish).not.toHaveBeenCalled();
        expect(clearAuth).not.toHaveBeenCalled();
      },
    );

    it.each([
      "missing",
      "tampered",
      "wrong-flow",
      "expired",
      "future",
      "private-handle",
      "host",
      "ambiguous",
    ] as const)(
      "denies %s state before any SDK, quota, consumption or cookie work",
      async (variant) => {
        const options: Parameters<typeof providerFailure>[0] = {};
        if (variant === "missing") options.cookies = { [staffCookieName(config, "oauth")]: "" };
        if (variant === "tampered")
          options.cookies = { [staffCookieName(config, "oauth")]: "invalid" };
        if (variant === "wrong-flow")
          options.query = "error=access_denied&sb_flow_id=another-synthetic-flow";
        if (variant === "expired") options.bindingTime = now - STAFF_OAUTH_LIFETIME_SECONDS * 1000;
        if (variant === "future") options.bindingTime = now + 1000;
        if (variant === "private-handle")
          options.cookies = { [staffCookieName(config, "session")]: handle };
        if (variant === "host") options.host = "other.example.invalid";
        if (variant === "ambiguous")
          options.query = `error=access_denied&code=synthetic-code&sb_flow_id=${flowId}`;
        const response = await denied(
          providerFailure(options),
          variant === "ambiguous" ? 400 : variant === "private-handle" ? 409 : 403,
        );
        noExternalWork();
        expect(response.headers.has("set-cookie")).toBe(false);
        expect(finish).not.toHaveBeenCalled();
        expect(clearAuth).not.toHaveBeenCalled();
      },
    );

    it("cannot overwrite a concurrent successful callback's modeled cookies or burn its claim", async () => {
      const local = callbackAdapter("success-with-error-race");
      const entered = deferred<void>();
      const release = deferred<void>();
      seams.createAuth.mockReturnValueOnce(local.adapter);
      seams.consume.mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
      });
      const successful = callback();
      await entered.promise;
      const failure = await denied(providerFailure(), 401);
      expect(failure.headers.has("set-cookie")).toBe(false);
      expect(seams.createAuth).not.toHaveBeenCalled();
      expect(seams.consume).toHaveBeenCalledTimes(1);
      expect(seams.attempt).toHaveBeenCalledTimes(1);
      expect(local.finish).not.toHaveBeenCalled();
      expect(local.clear).not.toHaveBeenCalled();
      release.resolve();
      const response = await successful;
      await completedCallback(response);
      expect(local.exchange).toHaveBeenCalledExactlyOnceWith("synthetic-code", { flowId });
      expect(response.cookies.get(modeledAuthCookie)?.value).toBe(
        "success-with-error-race-exchanged",
      );
      expect(local.finish).toHaveBeenCalledTimes(1);
      expect(seams.discard).not.toHaveBeenCalled();
      noCallbackAuthority();
      // Separate requests and synthetic adapter publication, not browser/Redis evidence.
    });

    it("does not release or retry a previously consumed flow after a replayed provider error", async () => {
      await callback();
      const attempts = seams.attempt.mock.calls.length;
      const claims = seams.consume.mock.calls.length;
      const exchanges = exchange.mock.calls.length;
      const finishes = finish.mock.calls.length;
      const response = await denied(providerFailure(), 401);
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(seams.attempt).toHaveBeenCalledTimes(attempts);
      expect(seams.consume).toHaveBeenCalledTimes(claims);
      expect(exchange).toHaveBeenCalledTimes(exchanges);
      expect(finish).toHaveBeenCalledTimes(finishes);
      expect(seams.discard).not.toHaveBeenCalled();
      expect(clearAuth).not.toHaveBeenCalled();
      noCallbackAuthority();
    });
  });

  describe.each(["password", "callback"] as const)("%s failed-initiation cleanup", (kind) => {
    const returnedToken = kind === "password" ? passwordToken : exchangeToken;

    it.each(["acknowledged", "rejected", "lost reply"] as const)(
      "retains denial after %s cleanup using only the returned token",
      async (outcome) => {
        seams.tokenIdentity.mockImplementationOnce(async () => {
          events.push("identity");
          throw new RequestDenied(401);
        });
        seams.discard.mockImplementationOnce(async (requestAuth) => {
          events.push("discard");
          requestAuth.clearAuthCookies();
          return outcome === "acknowledged";
        });
        const response = await denied(initiation(kind), 401);
        expect(seams.discard).toHaveBeenCalledExactlyOnceWith(auth, returnedToken);
        expect(getSession).toHaveBeenCalledTimes(1);
        expect(kind === "password" ? password : exchange).toHaveBeenCalledTimes(1);
        expect(kind === "password" ? exchange : password).not.toHaveBeenCalled();
        expect(seams.tokenIdentity).toHaveBeenCalledExactlyOnceWith(auth, returnedToken);
        expect(seams.identity).not.toHaveBeenCalled();
        expect(events).toEqual(
          kind === "password"
            ? ["auth", "quota", "stored", "password", "identity", "discard", "clear-auth", "finish"]
            : [
                "quota",
                "consume",
                "auth",
                "stored",
                "exchange",
                "identity",
                "discard",
                "clear-auth",
                "finish",
              ],
        );
        expect(clearAuth).toHaveBeenCalledTimes(1);
        failedInitiationCookies(response, kind === "callback");
        expect(seams.admissionTotp).not.toHaveBeenCalled();
        expect(seams.admit).not.toHaveBeenCalled();
        expect(seams.revoke).not.toHaveBeenCalled();
        expect(seams.cancel).not.toHaveBeenCalled();
        // Rejection/lost provider reply is represented by false from the real helper's
        // contract. HTTP mocks do not establish provider behavior or cookie propagation.
      },
    );

    it.each([true, false])(
      "awaits acknowledged=%s cleanup before constructing/finishing denial",
      async (acknowledged) => {
        const entered = deferred<void>();
        const cleanup = deferred<boolean>();
        seams.tokenIdentity.mockRejectedValueOnce(new RequestDenied(401));
        seams.discard.mockImplementationOnce(async (requestAuth) => {
          events.push("discard");
          entered.resolve();
          const result = await cleanup.promise;
          requestAuth.clearAuthCookies();
          return result;
        });
        const result = initiation(kind);
        await entered.promise;
        expect(seams.discard).toHaveBeenCalledExactlyOnceWith(auth, returnedToken);
        expect(finish).not.toHaveBeenCalled();
        expect(clearAuth).not.toHaveBeenCalled();
        cleanup.resolve(acknowledged);
        await denied(result, 401);
        expect(events.slice(-3)).toEqual(["discard", "clear-auth", "finish"]);
        expect(finish).toHaveBeenCalledTimes(1);
        expect(kind === "password" ? password : exchange).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      "provider error",
      "missing session",
      "empty token",
      "lost reply",
      "error with token",
    ] as const)("does not infer cleanup authority after %s", async (variant) => {
      const sdk = kind === "password" ? password : exchange;
      if (variant === "lost reply")
        sdk.mockRejectedValueOnce(new Error("synthetic dependency detail"));
      else if (variant === "provider error" || variant === "error with token")
        sdk.mockResolvedValueOnce({
          data: {
            session:
              variant === "provider error"
                ? null
                : { access_token: "synthetic-untrusted-error-token" },
          },
          error: new Error("synthetic dependency detail"),
        });
      else sdk.mockResolvedValueOnce(initiatedReply(variant === "empty token" ? "" : undefined));
      const response = await denied(initiation(kind), variant === "lost reply" ? 503 : 401);
      expect(seams.discard).toHaveBeenCalledExactlyOnceWith(
        auth,
        variant === "empty token" ? "" : undefined,
      );
      expect(getSession).toHaveBeenCalledTimes(1);
      expect(sdk).toHaveBeenCalledTimes(1);
      expect(seams.identity).not.toHaveBeenCalled();
      expect(seams.admit).not.toHaveBeenCalled();
      expect(seams.revoke).not.toHaveBeenCalled();
      expect(seams.cancel).not.toHaveBeenCalled();
      expect(clearAuth).toHaveBeenCalledTimes(1);
      expect(finish).toHaveBeenCalledTimes(1);
      failedInitiationCookies(response, kind === "callback");
    });

    it.each(["nonstring token", "missing error"] as const)(
      "does not adopt %s from an initiation reply",
      async (variant) => {
        const sdk = kind === "password" ? password : exchange;
        const reply =
          variant === "nonstring token"
            ? { data: { session: { access_token: 7 } }, error: null }
            : { data: { session: { access_token: "synthetic-unacknowledged-token" } } };
        sdk.mockResolvedValueOnce(reply as unknown as ReturnType<typeof initiatedReply>);
        await denied(initiation(kind), 401);
        expect(seams.discard).toHaveBeenCalledExactlyOnceWith(auth, undefined);
        expect(seams.identity).not.toHaveBeenCalled();
        expect(sdk).toHaveBeenCalledTimes(1);
        expect(seams.admit).not.toHaveBeenCalled();
        expect(seams.revoke).not.toHaveBeenCalled();
      },
    );

    it.each(["stored session", "stored error", "stored throw", "quota"] as const)(
      "leaves pre-existing Auth untouched after %s preflight denial",
      async (variant) => {
        if (variant === "stored session")
          getSession.mockResolvedValueOnce({
            data: { session: { access_token: "synthetic-pre-existing-token" } },
            error: null,
          });
        if (variant === "stored error")
          getSession.mockResolvedValueOnce({
            data: { session: null },
            error: new Error("synthetic dependency detail"),
          });
        if (variant === "stored throw")
          getSession.mockRejectedValueOnce(new Error("synthetic dependency detail"));
        if (variant === "quota") seams.attempt.mockRejectedValueOnce(new RequestDenied(429));
        await denied(
          initiation(kind),
          variant === "quota" ? 429 : variant === "stored throw" ? 503 : 409,
        );
        if (kind === "callback" && variant !== "quota")
          expect(seams.consume).toHaveBeenCalledTimes(1);
        else expect(seams.consume).not.toHaveBeenCalled();
        expect(password).not.toHaveBeenCalled();
        expect(exchange).not.toHaveBeenCalled();
        expect(seams.identity).not.toHaveBeenCalled();
        expect(seams.discard).not.toHaveBeenCalled();
        expect(clearAuth).not.toHaveBeenCalled();
        expect(seams.admit).not.toHaveBeenCalled();
      },
    );
  });

  describe("consume-once callback orchestration (authored, NOT RUN)", () => {
    it.each(["acknowledged", "duplicate", "unavailable", "expired", "unexpected"] as const)(
      "awaits %s gate settlement before any exchange or publication",
      async (outcome) => {
        const local = callbackAdapter("settlement");
        seams.createAuth.mockReturnValue(local.adapter);
        const entered = deferred<void>();
        const settlement = deferred<void>();
        seams.consume.mockImplementationOnce(async () => {
          events.push("gate-enter");
          entered.resolve();
          await settlement.promise;
          events.push("gate-settle");
          if (outcome === "duplicate") throw new RequestDenied(409);
          if (outcome === "unavailable") throw new RequestDenied(503);
          if (outcome === "expired") throw new RequestDenied(403);
          if (outcome === "unexpected") throw new Error("synthetic dependency detail");
        });
        let settled = false;
        const pending = callback({ bindingTime: now }).then((response) => {
          settled = true;
          return response;
        });
        await entered.promise;
        expect(settled).toBe(false);
        expect(local.stored).not.toHaveBeenCalled();
        expect(seams.createAuth).not.toHaveBeenCalled();
        for (const seam of [
          local.exchange,
          local.clear,
          local.finish,
          seams.identity,
          seams.tokenIdentity,
          seams.discard,
        ])
          expect(seam).not.toHaveBeenCalled();
        noCallbackAuthority();
        settlement.resolve();
        if (outcome === "acknowledged") {
          const response = await pending;
          await completedCallback(response);
          expect(local.stored).toHaveBeenCalledTimes(1);
          expect(local.exchange).toHaveBeenCalledExactlyOnceWith("synthetic-code", { flowId });
          expect(events.indexOf("gate-settle")).toBeLessThan(events.indexOf("settlement:exchange"));
          expect(local.finish).toHaveBeenCalledTimes(1);
          expect(response.cookies.get(modeledAuthCookie)?.value).toBe("settlement-exchanged");
          cookie(response, "oauth", true);
          expect(seams.discard).not.toHaveBeenCalled();
        } else {
          const status = outcome === "duplicate" ? 409 : outcome === "expired" ? 403 : 503;
          gateDenial(await denied(pending, status), local);
        }
        expect(seams.consume).toHaveBeenCalledExactlyOnceWith(
          config,
          newStaffOAuthBinding(flowId, pkceDigest, config, config.csrfSecret, now),
          flowId,
        );
        noCallbackAuthority();
      },
    );

    it.each(["inside", "at", "after"] as const)(
      "independently enforces HTTP freshness %s the handoff deadline after a mocked claim",
      async (boundary) => {
        const local = callbackAdapter("freshness");
        seams.createAuth.mockReturnValue(local.adapter);
        const deadline = now + STAFF_HANDOFF_LIFETIME_SECONDS * 1000;
        // The mocked helper deliberately omits its own post-claim freshness check.
        seams.consume.mockImplementationOnce(async () => {
          vi.spyOn(Date, "now").mockReturnValue(
            deadline + (boundary === "inside" ? -1 : boundary === "at" ? 0 : 1),
          );
        });
        const pending = callback({ bindingTime: now });
        if (boundary === "inside") {
          await completedCallback(await pending);
          expect(local.exchange).toHaveBeenCalledExactlyOnceWith("synthetic-code", { flowId });
        } else {
          gateDenial(await denied(pending, 400), local);
          gateDenial(await denied(callback({ bindingTime: now }), 400), local);
          expect(local.stored).not.toHaveBeenCalled(); // Both requests fail before adapter/preflight.
        }
        expect(seams.consume).toHaveBeenCalledTimes(1); // No release, repair or retry after the claim.
        noCallbackAuthority();
      },
    );

    it("defines one concurrent winner and a loser that cannot publish modeled preflight cookies", async () => {
      const winner = callbackAdapter("winner");
      const loser = callbackAdapter("loser");
      seams.createAuth.mockReturnValueOnce(winner.adapter).mockReturnValueOnce(loser.adapter);
      const claimed = new Set<string>();
      const entered = deferred<void>();
      const release = deferred<void>();
      // A synchronous Set is a synthetic gate model, NOT Redis atomicity evidence.
      seams.consume.mockImplementation(async (_configuration, _binding, flow) => {
        if (claimed.has(flow)) throw new RequestDenied(409);
        claimed.add(flow);
        entered.resolve();
        await release.promise;
      });
      const winning = callback({ bindingTime: now });
      await entered.promise;
      const losing = await denied(callback({ bindingTime: now }), 409);
      gateDenial(losing, loser);
      expect(winner.exchange).not.toHaveBeenCalled();
      expect(winner.finish).not.toHaveBeenCalled();
      expect(winner.stored).not.toHaveBeenCalled();
      expect(loser.stored).not.toHaveBeenCalled();
      expect(winner.adapter).not.toBe(loser.adapter);
      release.resolve();
      const response = await winning;
      await completedCallback(response);
      expect(winner.stored).toHaveBeenCalledTimes(1);
      expect(winner.exchange).toHaveBeenCalledExactlyOnceWith("synthetic-code", { flowId });
      expect(loser.exchange).not.toHaveBeenCalled();
      expect(winner.finish).toHaveBeenCalledTimes(1);
      expect(loser.finish).not.toHaveBeenCalled();
      expect(response.cookies.get(modeledAuthCookie)?.value).toBe("winner-exchanged");
      cookie(response, "oauth", true);
      expect(validCsrfToken(cookie(response, "csrf").value, config.csrfSecret)).toBe(true);
      expect(seams.tokenIdentity).toHaveBeenCalledExactlyOnceWith(winner.adapter, exchangeToken);
      expect(seams.identity).not.toHaveBeenCalled();
      expect(seams.discard).not.toHaveBeenCalled();
      expect(seams.consume).toHaveBeenCalledTimes(2);
      expect(claimed.size).toBe(1);
      expect(losing.headers.has("set-cookie")).toBe(false);
      noCallbackAuthority();
    });

    it.each([
      "success",
      "provider error",
      "missing token",
      "identity failure",
      "lost exchange reply",
    ] as const)(
      "retains the modeled claim after %s and denies changed-code/issuance replay",
      async (outcome) => {
        const first = callbackAdapter("first");
        const replay = callbackAdapter("replay");
        seams.createAuth.mockReturnValueOnce(first.adapter).mockReturnValueOnce(replay.adapter);
        const claimed = new Set<string>();
        seams.consume.mockImplementation(async (_configuration, _binding, flow) => {
          if (claimed.has(flow)) throw new RequestDenied(409);
          claimed.add(flow);
        });
        if (outcome === "provider error")
          first.exchange.mockResolvedValueOnce({
            ...initiatedReply(exchangeToken),
            error: new Error("synthetic dependency detail"),
          });
        if (outcome === "missing token")
          first.exchange.mockResolvedValueOnce(initiatedReply(undefined));
        if (outcome === "identity failure")
          seams.tokenIdentity.mockRejectedValueOnce(new RequestDenied(403));
        if (outcome === "lost exchange reply")
          first.exchange.mockRejectedValueOnce(new Error("synthetic dependency detail"));
        const pending = callback({ bindingTime: now });
        if (outcome === "success") {
          await completedCallback(await pending);
          expect(first.clear).not.toHaveBeenCalled();
          expect(seams.discard).not.toHaveBeenCalled();
        } else {
          await denied(
            pending,
            outcome === "identity failure" ? 403 : outcome === "lost exchange reply" ? 503 : 401,
          );
          expect(seams.discard).toHaveBeenCalledExactlyOnceWith(
            first.adapter,
            outcome === "identity failure" ? exchangeToken : undefined,
          );
          expect(first.clear).toHaveBeenCalledTimes(1);
          expect(events.indexOf("first:clear")).toBeLessThan(events.indexOf("first:finish"));
        }
        expect(first.finish).toHaveBeenCalledTimes(1);
        expect(first.exchange).toHaveBeenCalledExactlyOnceWith("synthetic-code", { flowId });
        noCallbackAuthority();
        seams.identity.mockClear();
        seams.tokenIdentity.mockClear();
        seams.discard.mockClear();
        vi.spyOn(Date, "now").mockReturnValue(now + 1000);
        const response = await denied(
          callback({ code: "synthetic-changed-code", bindingTime: now + 1000 }),
          409,
        );
        gateDenial(response, replay);
        expect(replay.stored).not.toHaveBeenCalled();
        expect(seams.consume.mock.calls).toEqual([
          [
            config,
            newStaffOAuthBinding(flowId, pkceDigest, config, config.csrfSecret, now),
            flowId,
          ],
          [
            config,
            newStaffOAuthBinding(flowId, pkceDigest, config, config.csrfSecret, now + 1000),
            flowId,
          ],
        ]);
        expect(claimed.size).toBe(1);
        expect(first.exchange).toHaveBeenCalledTimes(1);
      },
    );

    it("retains a synthetic uncertain claim and denies replay without any exchange or cookie publication", async () => {
      const first = callbackAdapter("uncertain");
      const replay = callbackAdapter("uncertain-replay");
      seams.createAuth.mockReturnValueOnce(first.adapter).mockReturnValueOnce(replay.adapter);
      const claimed = new Set<string>();
      seams.consume.mockImplementation(async (_configuration, _binding, flow) => {
        if (claimed.has(flow)) throw new RequestDenied(409);
        claimed.add(flow);
        throw new RequestDenied(503); // Modeled claim followed by a lost acknowledgement.
      });
      gateDenial(await denied(callback({ bindingTime: now }), 503), first);
      gateDenial(
        await denied(callback({ code: "synthetic-changed-code", bindingTime: now }), 409),
        replay,
      );
      expect(seams.consume).toHaveBeenCalledTimes(2);
      expect(claimed.size).toBe(1);
      expect(first.stored).not.toHaveBeenCalled();
      expect(replay.stored).not.toHaveBeenCalled();
    });
  });

  it.each([
    "missing-binding",
    "wrong-flow",
    "duplicate-code",
    "extra-field",
    "private-session",
  ] as const)("denies callback %s before Auth/provider construction", async (variant) => {
    const url = new URL(
      `${config.appOrigin}/auth/callback?code=synthetic-code&sb_flow_id=${flowId}`,
    );
    if (variant === "duplicate-code") url.searchParams.append("code", "synthetic-code");
    if (variant === "extra-field") url.searchParams.set("identity", "synthetic");
    const cookies: Record<string, string> = { [pkceCookie.name]: pkceCookie.value };
    if (variant !== "missing-binding")
      cookies[staffCookieName(config, "oauth")] = newStaffOAuthBinding(
        variant === "wrong-flow" ? "synthetic-other-flow" : flowId,
        pkceDigest,
        config,
        config.csrfSecret,
        now,
      );
    if (variant === "private-session") cookies[staffCookieName(config, "session")] = handle;
    const request = new NextRequest(url, {
      headers: {
        host: new URL(config.appOrigin).host,
        cookie: Object.entries(cookies)
          .map(([key, value]) => `${key}=${value}`)
          .join("; "),
      },
    });
    await denied(
      staffCallback(request),
      variant === "private-session" ? 409 : variant === "wrong-flow" ? 403 : 400,
    );
    noExternalWork();
  });
});
