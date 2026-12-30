import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AccountInitiationFailed,
  prepareAccountInitiation,
  submitAccountInitiation,
  type AccountCaptchaTokens,
  type AccountCredentials,
  type AccountInitiationFields,
  type AccountInitiation,
} from "./account-initiation-request";
import { ACCOUNT_RESEND_MESSAGE } from "./account-response-contract";

const csrf = `${"c".repeat(43)}.${"m".repeat(43)}`;
const prepared = { csrf, captchaSiteKey: "s".repeat(24), captchaBinding: "a".repeat(64) };
const origins = {
  appOrigin: "https://public.example",
  supabaseOrigin: "https://project.supabase.co",
};
const credentials = { email: " person@example.invalid ", password: "  existing password  " };
const identity = { state: "identity_verified", next: "/account" };
const confirmation = {
  state: "confirmation_requested",
  message:
    "If signup can proceed, use the confirmation email in this browser within ten minutes. No customer account or terms acceptance has been created.",
};
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
function googleUrl() {
  const callback = new URL("/auth/callback", origins.appOrigin);
  callback.searchParams.set("binding", "b".repeat(43));
  callback.searchParams.set("sb_flow_id", "flow_1234");
  const url = new URL("/auth/v1/authorize", origins.supabaseOrigin);
  url.searchParams.set("provider", "google");
  url.searchParams.set("redirect_to", callback.href);
  url.searchParams.set("code_challenge", "p".repeat(43));
  url.searchParams.set("code_challenge_method", "s256");
  return url;
}
function submit(
  command: AccountInitiation = "password",
  suppliedCredentials: AccountInitiationFields | undefined = credentials,
  tokens: AccountCaptchaTokens = { hosted: "hosted-token" },
  signal = new AbortController().signal,
  attempted = vi.fn(),
) {
  return submitAccountInitiation(
    command,
    prepared,
    suppliedCredentials,
    tokens,
    origins,
    signal,
    attempted,
  );
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("explicit account initiation (mocked fetch; execution deferred)", () => {
  it("sends a bounded name only for email signup, never for password sign-in", async () => {
    for (const command of ["signup", "password"] as const) {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(
          json(command === "signup" ? confirmation : identity, command === "signup" ? 202 : 200),
        );
      vi.stubGlobal("fetch", fetch);
      await submit(
        command,
        { ...credentials, fullName: "  Ada Student  " },
        command === "signup"
          ? { application: "application-token", hosted: "hosted-token" }
          : { hosted: "hosted-token" },
      );
      const fields = fetch.mock.calls[0][1].body as URLSearchParams;
      expect(fields.get("full_name")).toBe(command === "signup" ? "Ada Student" : null);
      expect(fields.has("data")).toBe(false);
      expect(fields.has("role")).toBe(false);
    }
  });
  it.each(["", " ", "n".repeat(121), "name\u0000", "name\nline"])(
    "does not POST malformed signup names (%j)",
    async (fullName) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      const attempted = vi.fn();
      await expect(
        submit(
          "signup",
          { ...credentials, fullName },
          { application: "application-token", hosted: "hosted-token" },
          new AbortController().signal,
          attempted,
        ),
      ).rejects.toMatchObject({ mutationAttempted: false });
      expect(fetch).not.toHaveBeenCalled();
      expect(attempted).not.toHaveBeenCalled();
    },
  );
  it("prepares only at the fixed CSRF GET endpoint using protected transport options", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json(prepared));
    vi.stubGlobal("fetch", fetch);
    expect(await prepareAccountInitiation(new AbortController().signal)).toEqual(prepared);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [endpoint, options] = fetch.mock.calls[0] as [string, RequestInit];
    expect(endpoint).toBe("/api/account/csrf");
    expect(options.method).toBe("GET");
    expect(options.headers).toEqual({ Accept: "application/json" });
    expect(options.body).toBeUndefined();
    expect(options).toMatchObject({
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
  });

  it("fails preparation without exposing remote details or initiating an account POST", async () => {
    for (const response of [
      json({ error: "provider-detail-never-shown" }, 503),
      json(prepared, 202),
      json({ ...prepared, code: "unexpected" }),
      json({ ...prepared, captchaBinding: "G".repeat(64) }),
      new Response("<html>untrusted</html>", { headers: { "content-type": "text/html" } }),
      new Response("x".repeat(16_385), { headers: { "content-type": "application/json" } }),
    ]) {
      const fetch = vi.fn().mockResolvedValueOnce(response);
      vi.stubGlobal("fetch", fetch);
      const work = prepareAccountInitiation(new AbortController().signal);
      await expect(work).rejects.toBeInstanceOf(AccountInitiationFailed);
      await expect(work).rejects.toMatchObject({
        mutationAttempted: false,
        message: new AccountInitiationFailed(false).message,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("never fetches for preparation or submission with an already aborted signal", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    controller.abort();
    const attempted = vi.fn();
    await expect(prepareAccountInitiation(controller.signal)).rejects.toMatchObject({
      mutationAttempted: false,
    });
    await expect(
      submit("password", credentials, { hosted: "hosted-token" }, controller.signal, attempted),
    ).rejects.toMatchObject({ mutationAttempted: false });
    expect(fetch).not.toHaveBeenCalled();
    expect(attempted).not.toHaveBeenCalled();
  });

  it("bounds stalled preparation to eight seconds even when fetch ignores cancellation", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockImplementation(() => new Promise(() => undefined));
    vi.stubGlobal("fetch", fetch);
    const work = prepareAccountInitiation(new AbortController().signal);
    const rejected = expect(work).rejects.toMatchObject({ mutationAttempted: false });
    await vi.advanceTimersByTimeAsync(8_000);
    await rejected;
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("posts only password fields and a hosted CAPTCHA, trimming email but preserving password bytes", async () => {
    const attempted = vi.fn();
    const fetch = vi.fn().mockImplementation(() => {
      expect(attempted).toHaveBeenCalledTimes(1);
      return Promise.resolve(json(identity));
    });
    vi.stubGlobal("fetch", fetch);
    expect(
      await submit(
        "password",
        credentials,
        { hosted: "hosted-token" },
        new AbortController().signal,
        attempted,
      ),
    ).toEqual(identity);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [endpoint, options] = fetch.mock.calls[0] as [string, RequestInit];
    expect(endpoint).toBe("/api/account/password");
    expect(options.method).toBe("POST");
    expect(options.headers).toEqual({
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
    });
    expect(options.body).toBeInstanceOf(URLSearchParams);
    expect([...new URLSearchParams(String(options.body)).entries()]).toEqual([
      ["csrf", csrf],
      ["email", "person@example.invalid"],
      ["password", credentials.password],
      ["auth_captcha", "hosted-token"],
    ]);
    expect(options).toMatchObject({
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
  });

  it("posts independent signup CAPTCHA tokens and accepts confirmation without claiming onboarding", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(json(confirmation, 202));
    vi.stubGlobal("fetch", fetch);
    expect(
      await submit("signup", credentials, {
        hosted: "hosted-token",
        application: "application-token",
      }),
    ).toEqual({ state: "confirmation_requested" });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [endpoint, options] = fetch.mock.calls[0] as [string, RequestInit];
    expect(endpoint).toBe("/api/account/signup");
    expect([...new URLSearchParams(String(options.body)).entries()]).toEqual([
      ["csrf", csrf],
      ["email", "person@example.invalid"],
      ["password", credentials.password],
      ["auth_captcha", "hosted-token"],
      ["captcha", "application-token"],
    ]);
  });

  it("posts email-only resend with independent CAPTCHA tokens and protected transport options", async () => {
    const attempted = vi.fn();
    const fetch = vi.fn().mockImplementation(() => {
      expect(attempted).toHaveBeenCalledTimes(1);
      return Promise.resolve(
        json({ state: "confirmation_requested", message: ACCOUNT_RESEND_MESSAGE }, 202),
      );
    });
    vi.stubGlobal("fetch", fetch);
    expect(
      await submit(
        "resend",
        { email: credentials.email },
        { application: "application-token", hosted: "hosted-token" },
        new AbortController().signal,
        attempted,
      ),
    ).toEqual({ state: "confirmation_requested" });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [endpoint, options] = fetch.mock.calls[0] as [string, RequestInit];
    expect(endpoint).toBe("/api/account/resend");
    expect(options.method).toBe("POST");
    expect(options.headers).toEqual({
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
    });
    expect([...new URLSearchParams(String(options.body)).entries()]).toEqual([
      ["csrf", csrf],
      ["email", "person@example.invalid"],
      ["auth_captcha", "hosted-token"],
      ["captcha", "application-token"],
    ]);
    expect(options).toMatchObject({
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
  });

  it("rejects resend password and metadata extras without reading a password getter or attempting POST", async () => {
    const readPassword = vi.fn(() => {
      throw new Error("password must never be read");
    });
    const passwordExtra = { email: credentials.email };
    Object.defineProperty(passwordExtra, "password", { enumerable: true, get: readPassword });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const fields of [passwordExtra, credentials, { email: credentials.email, metadata: {} }]) {
      const attempted = vi.fn();
      await expect(
        submit(
          "resend",
          fields,
          { application: "application-token", hosted: "hosted-token" },
          new AbortController().signal,
          attempted,
        ),
      ).rejects.toMatchObject({ mutationAttempted: false });
      expect(attempted).not.toHaveBeenCalled();
    }
    expect(readPassword).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects invalid resend email shapes and missing, malformed or reused tokens before POST", async () => {
    const dual = { application: "application-token", hosted: "hosted-token" };
    const cases: [AccountInitiationFields | undefined, AccountCaptchaTokens][] = [
      [undefined, dual],
      [{ email: "" }, dual],
      [{ email: " " }, dual],
      [{ email: "e".repeat(321) }, dual],
      [Object.create({ email: credentials.email }) as AccountInitiationFields, dual],
      [{ email: credentials.email }, {}],
      [{ email: credentials.email }, { application: "application-token" }],
      [{ email: credentials.email }, { hosted: "hosted-token" }],
      [{ email: credentials.email }, { application: "same-token", hosted: "same-token" }],
      [{ email: credentials.email }, { application: "bad token", hosted: "hosted-token" }],
      [
        { email: credentials.email },
        { application: "application-token", hosted: "h".repeat(2049) },
      ],
    ];
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    for (const [fields, tokens] of cases) {
      const attempted = vi.fn();
      // Pass undefined through unchanged: the convenience helper defaults it to password credentials.
      await expect(
        submitAccountInitiation(
          "resend",
          prepared,
          fields,
          tokens,
          origins,
          new AbortController().signal,
          attempted,
        ),
      ).rejects.toMatchObject({ mutationAttempted: false });
      expect(attempted).not.toHaveBeenCalled();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("treats lost or unverified resend replies as attempted unknown outcomes without retry", async () => {
    const responses = [
      json(confirmation, 202),
      json(identity),
      json({ state: "confirmation_requested", message: ACCOUNT_RESEND_MESSAGE }, 200),
      json(
        { state: "confirmation_requested", message: ACCOUNT_RESEND_MESSAGE, delivered: true },
        202,
      ),
    ];
    for (const response of [...responses, undefined]) {
      const fetch = response
        ? vi.fn().mockResolvedValueOnce(response)
        : vi.fn().mockRejectedValueOnce(new Error("private-provider-detail"));
      vi.stubGlobal("fetch", fetch);
      const attempted = vi.fn();
      await expect(
        submit(
          "resend",
          { email: credentials.email },
          { application: "application-token", hosted: "hosted-token" },
          new AbortController().signal,
          attempted,
        ),
      ).rejects.toMatchObject({ mutationAttempted: true });
      expect(attempted).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("posts Google application CAPTCHA only and returns a validated URL without navigating", async () => {
    const url = googleUrl();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json({ state: "provider_redirect", url: url.href }));
    vi.stubGlobal("fetch", fetch);
    const attempted = vi.fn();
    expect(
      await submitAccountInitiation(
        "google",
        prepared,
        undefined,
        { application: "application-token" },
        origins,
        new AbortController().signal,
        attempted,
      ),
    ).toEqual({ state: "provider_redirect", url: url.href });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(attempted).toHaveBeenCalledTimes(1);
    const [endpoint, options] = fetch.mock.calls[0] as [string, RequestInit];
    expect(endpoint).toBe("/api/account/google");
    expect([...new URLSearchParams(String(options.body)).entries()]).toEqual([
      ["csrf", csrf],
      ["captcha", "application-token"],
    ]);
  });

  it("rejects absent, empty, oversized credentials and short new passwords before an attempt", async () => {
    const cases: [AccountInitiation, AccountCredentials | undefined][] = [
      ["password", undefined],
      ["password", { email: "   ", password: "valid" }],
      ["password", { email: "e".repeat(321), password: "valid" }],
      ["password", { email: "person@example.invalid", password: "" }],
      ["password", { email: "person@example.invalid", password: "p".repeat(1025) }],
      ["signup", { email: "person@example.invalid", password: "p".repeat(11) }],
    ];
    for (const [command, supplied] of cases) {
      const fetch = vi.fn();
      const attempted = vi.fn();
      vi.stubGlobal("fetch", fetch);
      await expect(
        submitAccountInitiation(
          command,
          prepared,
          supplied,
          {
            hosted: "hosted-token",
            ...(command === "signup" ? { application: "application-token" } : {}),
          },
          origins,
          new AbortController().signal,
          attempted,
        ),
      ).rejects.toMatchObject({ mutationAttempted: false });
      expect(fetch).not.toHaveBeenCalled();
      expect(attempted).not.toHaveBeenCalled();
    }
  });

  it("accepts the authored credential/token length boundaries without rewriting existing passwords", async () => {
    for (const [command, password] of [
      ["password", "p"],
      ["signup", "p".repeat(12)],
      ["signup", "p".repeat(1024)],
    ] as const) {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(
          json(
            command === "password" ? identity : confirmation,
            command === "password" ? 200 : 202,
          ),
        );
      vi.stubGlobal("fetch", fetch);
      await submit(
        command,
        { email: "e".repeat(320), password },
        {
          hosted: "h".repeat(2048),
          ...(command === "signup" ? { application: "a".repeat(2048) } : {}),
        },
      );
      const options = fetch.mock.calls[0][1] as RequestInit;
      expect(new URLSearchParams(String(options.body)).get("password")).toBe(password);
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects malformed tokens, missing consumers, token reuse and cross-consumer extras before dispatch", async () => {
    const cases: [AccountInitiation, AccountCredentials | undefined, AccountCaptchaTokens][] = [
      ["password", credentials, {}],
      ["password", credentials, { hosted: "" }],
      ["password", credentials, { hosted: "bad token" }],
      ["password", credentials, { hosted: "h".repeat(2049) }],
      ["password", credentials, { hosted: "hosted-token", application: "application-token" }],
      ["signup", credentials, { hosted: "hosted-token" }],
      ["signup", credentials, { application: "application-token" }],
      ["signup", credentials, { hosted: "same-token", application: "same-token" }],
      ["google", undefined, {}],
      ["google", undefined, { application: "bad/token" }],
      ["google", credentials, { application: "application-token" }],
      ["google", undefined, { application: "application-token", hosted: "hosted-token" }],
    ];
    for (const [command, supplied, tokens] of cases) {
      const fetch = vi.fn();
      const attempted = vi.fn();
      vi.stubGlobal("fetch", fetch);
      await expect(
        submitAccountInitiation(
          command,
          prepared,
          supplied,
          tokens,
          origins,
          new AbortController().signal,
          attempted,
        ),
      ).rejects.toMatchObject({ mutationAttempted: false });
      expect(fetch).not.toHaveBeenCalled();
      expect(attempted).not.toHaveBeenCalled();
    }
  });

  it("revalidates preparation and rejects unknown commands before notifying an attempt", async () => {
    for (const preparation of [
      { ...prepared, csrf: "invalid" },
      { ...prepared, captchaSiteKey: "short" },
      { ...prepared, captchaBinding: "A".repeat(64) },
      { ...prepared, code: "unexpected" },
    ]) {
      const fetch = vi.fn();
      const attempted = vi.fn();
      vi.stubGlobal("fetch", fetch);
      await expect(
        submitAccountInitiation(
          "password",
          preparation,
          credentials,
          { hosted: "hosted-token" },
          origins,
          new AbortController().signal,
          attempted,
        ),
      ).rejects.toMatchObject({ mutationAttempted: false });
      expect(fetch).not.toHaveBeenCalled();
      expect(attempted).not.toHaveBeenCalled();
    }
    const fetch = vi.fn();
    const attempted = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      submitAccountInitiation(
        "logout" as AccountInitiation,
        prepared,
        credentials,
        { hosted: "hosted-token" },
        origins,
        new AbortController().signal,
        attempted,
      ),
    ).rejects.toMatchObject({ mutationAttempted: false });
    expect(fetch).not.toHaveBeenCalled();
    expect(attempted).not.toHaveBeenCalled();
  });

  it("marks network or unverified replies unknown without retrying or exposing provider details", async () => {
    for (const outcome of [
      () => Promise.reject(new Error("provider-detail-never-shown")),
      () => Promise.resolve(json({ ...identity, next: "https://hostile.invalid" })),
      () => Promise.resolve(json({ ...identity, customerCreated: true })),
      () => Promise.resolve(json(identity, 202)),
      () => Promise.resolve(json({ error: "provider-detail-never-shown" }, 503)),
      () =>
        Promise.resolve(
          new Response("not-json", { headers: { "content-type": "application/json" } }),
        ),
    ]) {
      const fetch = vi.fn().mockImplementationOnce(outcome);
      const attempted = vi.fn();
      vi.stubGlobal("fetch", fetch);
      const work = submit(
        "password",
        credentials,
        { hosted: "hosted-token" },
        new AbortController().signal,
        attempted,
      );
      await expect(work).rejects.toBeInstanceOf(AccountInitiationFailed);
      await expect(work).rejects.toMatchObject({
        mutationAttempted: true,
        message: new AccountInitiationFailed(true).message,
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(attempted).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects false signup success and untrusted Google redirect variants after an attempt", async () => {
    const signupReplies = [
      json(identity),
      json(confirmation, 200),
      json({ ...confirmation, message: "Customer created." }, 202),
    ];
    for (const response of signupReplies) {
      const fetch = vi.fn().mockResolvedValueOnce(response);
      vi.stubGlobal("fetch", fetch);
      await expect(
        submit("signup", credentials, { hosted: "hosted-token", application: "application-token" }),
      ).rejects.toMatchObject({ mutationAttempted: true });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
    for (const mutate of [
      (url: URL) => {
        url.hostname = "hostile.invalid";
      },
      (url: URL) => {
        url.searchParams.set("code_challenge_method", "plain");
      },
      (url: URL) => {
        url.searchParams.append("provider", "google");
      },
      (url: URL) => {
        url.searchParams.set("redirect_to", "https://hostile.invalid/auth/callback");
      },
      (url: URL) => {
        const callback = new URL(url.searchParams.get("redirect_to")!);
        callback.searchParams.append("binding", "b".repeat(43));
        url.searchParams.set("redirect_to", callback.href);
      },
    ]) {
      const url = googleUrl();
      mutate(url);
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(json({ state: "provider_redirect", url: url.href }));
      vi.stubGlobal("fetch", fetch);
      await expect(
        submitAccountInitiation(
          "google",
          prepared,
          undefined,
          { application: "application-token" },
          origins,
          new AbortController().signal,
          vi.fn(),
        ),
      ).rejects.toMatchObject({ mutationAttempted: true });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("distinguishes Google request failures without exposing raw server messages or retrying", async () => {
    for (const [status, state] of [
      [403, "google_denied"],
      [409, "session_conflict"],
      [429, "rate_limited"],
      [503, "google_unavailable"],
    ] as const) {
      const error =
        status === 503
          ? "Account access is unavailable."
          : "This account request could not be accepted.";
      const fetch = vi.fn().mockResolvedValueOnce(json({ error }, status));
      vi.stubGlobal("fetch", fetch);
      const reply = await submitAccountInitiation(
        "google",
        prepared,
        undefined,
        { application: "application-token" },
        origins,
        new AbortController().signal,
        vi.fn(),
      );
      expect(reply).toEqual({ state });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("preserves exact denials and cleanup distinctions without converting them to identity success", async () => {
    for (const [body, status, expected] of [
      [
        { error: "This account request could not be accepted." },
        409,
        { state: "session_conflict" },
      ],
      [{ error: "This account request could not be accepted." }, 429, { state: "denied" }],
      [{ error: "Account access is unavailable." }, 503, { state: "denied" }],
      [
        { error: "Account access could not be completed.", cleanup: "provider_acknowledged" },
        503,
        { state: "cleanup", provider: "provider_acknowledged" },
      ],
      [
        { error: "Account access could not be completed.", cleanup: "unknown" },
        503,
        { state: "cleanup", provider: "unknown" },
      ],
    ] as const) {
      const fetch = vi.fn().mockResolvedValueOnce(json(body, status));
      vi.stubGlobal("fetch", fetch);
      expect(await submit()).toEqual(expected);
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("conservatively marks attempt-notification failure or abort as unknown even before fetch dispatch", async () => {
    for (const fail of [true, false]) {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      const controller = new AbortController();
      const attempted = vi.fn(() => {
        if (fail) throw new Error("control-detail-never-shown");
        controller.abort();
      });
      await expect(
        submit("password", credentials, { hosted: "hosted-token" }, controller.signal, attempted),
      ).rejects.toMatchObject({
        mutationAttempted: true,
        message: new AccountInitiationFailed(true).message,
      });
      expect(attempted).toHaveBeenCalledTimes(1);
      expect(fetch).not.toHaveBeenCalled();
    }
  });

  it("bounds an attempted POST to thirty seconds without an automatic retry", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockImplementation(() => new Promise(() => undefined));
    vi.stubGlobal("fetch", fetch);
    const attempted = vi.fn();
    const work = submit(
      "password",
      credentials,
      { hosted: "hosted-token" },
      new AbortController().signal,
      attempted,
    );
    const rejected = expect(work).rejects.toMatchObject({ mutationAttempted: true });
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(attempted).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("treats abort during POST dispatch as unknown before a response reader is acquired", async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(body) {
        body.enqueue(new TextEncoder().encode('{"state":'));
      },
      cancel,
    });
    const fetch = vi.fn().mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve(
        new Response(stream, { headers: { "content-type": "application/json" } }),
      );
    });
    vi.stubGlobal("fetch", fetch);
    await expect(
      submit("password", credentials, { hosted: "hosted-token" }, controller.signal),
    ).rejects.toMatchObject({ mutationAttempted: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    // Abort before a reader is acquired cannot establish whether the server processed the POST.
    // A separately timed body-read case below exercises reader cancellation rather than this early-abort race.
    await stream.cancel();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("times out a partially received POST response and cancels its acquired reader", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(body) {
        body.enqueue(new TextEncoder().encode('{"state":'));
      },
      cancel,
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(stream, { headers: { "content-type": "application/json" } }),
      );
    vi.stubGlobal("fetch", fetch);
    const work = submit();
    const rejected = expect(work).rejects.toMatchObject({ mutationAttempted: true });
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(stream.locked).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
