import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AccountRequestDenied,
  accountBodyBytes,
  boundedAccountForm,
  newAccountCsrf,
  requireAccountCsrf,
  requireAccountHost,
  requireAccountPost,
  validAccountCsrf,
} from "./account-request-security";

const origin = "https://account.example.invalid";
const secret = "s".repeat(43);
const encode = (value: string) => new TextEncoder().encode(value);
function stream(...chunks: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}
function form(
  body: string | ReadableStream<Uint8Array> | null,
  headers: HeadersInit = {},
  signal?: AbortSignal,
) {
  const supplied = new Headers({ "content-type": "application/x-www-form-urlencoded" });
  new Headers(headers).forEach((value, name) => supplied.set(name, value));
  return new Request(`${origin}/api/account/password`, {
    method: "POST",
    headers: supplied,
    body,
    signal,
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}
function watchedStream(chunk?: Uint8Array) {
  let started!: () => void;
  const reading = new Promise<void>((resolve) => {
    started = resolve;
  });
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (chunk) controller.enqueue(chunk);
    },
    cancel,
  });
  const acquire = body.getReader.bind(body);
  let readCount = 0;
  vi.spyOn(body, "getReader").mockImplementation(() => {
    const reader = acquire();
    const next = reader.read.bind(reader);
    vi.spyOn(reader, "read").mockImplementation(() => {
      readCount += 1;
      if (readCount === (chunk ? 2 : 1)) started();
      return next();
    });
    return reader;
  });
  return { body, cancel, reading };
}
async function denied(work: Promise<unknown>, status = 400) {
  await expect(work).rejects.toMatchObject({
    name: "AccountRequestDenied",
    status,
    message: "This account request could not be accepted.",
  });
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// Real public boundary/parser with native Requests/streams and synthetic timing/cleanup.
// Authored, NOT RUN; no proxy disconnect, provider, browser or rollback evidence.
describe("public request-security boundaries (authored, NOT RUN)", () => {
  it("requires the exact URL origin and Host, ignoring forwarded authority", () => {
    const request = new Request(`${origin}/api/account/password`, {
      headers: { host: "account.example.invalid" },
    });
    expect(() => requireAccountHost(request, origin)).not.toThrow();
    const invalidHosts: Record<string, string>[] = [
      {},
      { host: "account.example.invalid:443" },
      { host: "ACCOUNT.example.invalid" },
      { host: "other.example.invalid", "x-forwarded-host": "account.example.invalid" },
    ];
    for (const headers of invalidHosts)
      expect(() => requireAccountHost(new Request(request.url, { headers }), origin)).toThrow(
        AccountRequestDenied,
      );
    expect(() =>
      requireAccountHost(
        new Request("https://other.example.invalid/path", {
          headers: { host: "account.example.invalid" },
        }),
        origin,
      ),
    ).toThrow(AccountRequestDenied);
  });

  it("requires POST and exact Origin, with absent or same-origin fetch metadata only", () => {
    for (const site of [undefined, "same-origin"]) {
      const headers = new Headers({ host: "account.example.invalid", origin });
      if (site) headers.set("sec-fetch-site", site);
      expect(() =>
        requireAccountPost(new Request(`${origin}/path`, { method: "POST", headers }), origin),
      ).not.toThrow();
    }
    for (const [method, suppliedOrigin, site] of [
      ["GET", origin, "same-origin"],
      ["POST", "null", "same-origin"],
      ["POST", `${origin}/`, "same-origin"],
      ["POST", origin, "same-site"],
      ["POST", origin, "cross-site"],
      ["POST", origin, "none"],
    ])
      expect(() =>
        requireAccountPost(
          new Request(`${origin}/path`, {
            method,
            headers: {
              host: "account.example.invalid",
              origin: suppliedOrigin,
              "sec-fetch-site": site,
            },
          }),
          origin,
        ),
      ).toThrow(AccountRequestDenied);
  });

  it("requires a signed matching CSRF token, not mere cookie/submission equality", () => {
    const token = newAccountCsrf(secret);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);
    expect(validAccountCsrf(token, secret)).toBe(true);
    expect(() => requireAccountCsrf(token, token, secret)).not.toThrow();
    const forged = `${"x".repeat(43)}.${"y".repeat(43)}`;
    for (const [cookie, submitted, key] of [
      [undefined, token, secret],
      [token, newAccountCsrf(secret), secret],
      [token, `${token}x`, secret],
      [forged, forged, secret],
      [token, token, "t".repeat(43)],
    ] as const)
      expect(() => requireAccountCsrf(cookie, submitted, key)).toThrow(AccountRequestDenied);
    for (const candidate of ["", token.slice(1), `${token}.extra`, "é".repeat(87)])
      expect(validAccountCsrf(candidate, secret)).toBe(false);
  });
});

describe("public body reader (authored, NOT RUN)", () => {
  it("accepts an inclusive aggregate byte bound across chunks and releases its lock", async () => {
    vi.useFakeTimers();
    const body = stream(encode("é"), encode("ab"));
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    expect(await accountBodyBytes(body, 4, 5_000, 400, controller.signal)).toEqual(
      Buffer.from("éab"),
    );
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(controller.signal.aborted).toBe(false);
  });

  it("retains backward-compatible optional cancellation and custom denial statuses", async () => {
    expect(await accountBodyBytes(stream(encode("ok")), 2, 2_500, 503)).toEqual(Buffer.from("ok"));
    await denied(accountBodyBytes(stream(encode("é")), 1, 2_500, 503), 503);
  });

  it.each([400, 503])(
    "rejects missing or externally locked bodies with generic status %i",
    async (status) => {
      await denied(accountBodyBytes(null, 4, 5_000, status), status);
      const body = stream(encode("ok"));
      const reader = body.getReader();
      await denied(accountBodyBytes(body, 4, 5_000, status), status);
      expect(body.locked).toBe(true); // This helper must not release somebody else's reader.
      reader.releaseLock();
    },
  );

  it("does not acquire a reader or create a timer for an already-aborted caller", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    controller.abort(new Error("Synthetic private reason"));
    const body = stream(encode("ignored"));
    const acquire = vi.spyOn(body, "getReader");
    await denied(accountBodyBytes(body, 16, 5_000, 400, controller.signal));
    expect(acquire).not.toHaveBeenCalled();
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([undefined, "partial"])(
    "cancels a stalled read after %s input without waiting for the deadline",
    async (partial) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      const { body, cancel, reading } = watchedStream(partial ? encode(partial) : undefined);
      const remove = vi.spyOn(controller.signal, "removeEventListener");
      const work = accountBodyBytes(body, 16, 5_000, 400, controller.signal);
      const rejection = denied(work);
      await reading;
      expect(body.locked).toBe(true);
      controller.abort(new Error("Synthetic private cancellation"));
      await rejection;
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(body.locked).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    },
  );

  it("uses one stream-wide deadline rather than resetting it after a chunk", async () => {
    vi.useFakeTimers();
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        source = controller;
      },
      cancel,
    });
    const work = accountBodyBytes(body, 16, 5_000);
    const rejection = denied(work);
    await vi.advanceTimersByTimeAsync(4_000);
    source.enqueue(encode("partial"));
    await vi.advanceTimersByTimeAsync(999);
    expect(body.locked).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await rejection;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("denies cancellation observed alongside a completed read instead of delivering bytes", async () => {
    const controller = new AbortController();
    const body = stream(encode("ok"));
    const acquire = body.getReader.bind(body);
    vi.spyOn(body, "getReader").mockImplementation(() => {
      const reader = acquire();
      const next = reader.read.bind(reader);
      vi.spyOn(reader, "read").mockImplementationOnce(() => {
        const pending = next();
        controller.abort();
        return pending;
      });
      return reader;
    });
    await denied(accountBodyBytes(body, 2, 5_000, 400, controller.signal));
    expect(body.locked).toBe(false);
  });

  it("denies streamed overflow independently of the caller's declared-length claims", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encode("ab"));
        controller.enqueue(encode("é"));
      },
      cancel,
    });
    await denied(accountBodyBytes(body, 3, 5_000));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it("sanitizes an underlying stream error and releases the acquired reader", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("Synthetic driver/body details must not escape"));
      },
    });
    await denied(accountBodyBytes(body, 16, 5_000, 503), 503);
    expect(body.locked).toBe(false);
  });

  it.each(["throw", "reject", "pending"] as const)(
    "does not await or expose %s reader cleanup",
    async (kind) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      let started!: () => void;
      const reading = new Promise<void>((resolve) => {
        started = resolve;
      });
      const body = new ReadableStream<Uint8Array>();
      const acquire = body.getReader.bind(body);
      let release!: ReturnType<typeof vi.spyOn>;
      vi.spyOn(body, "getReader").mockImplementation(() => {
        const reader = acquire();
        const cancel = reader.cancel.bind(reader);
        const next = reader.read.bind(reader);
        vi.spyOn(reader, "read").mockImplementation(() => {
          started();
          return next();
        });
        vi.spyOn(reader, "cancel").mockImplementation(() => {
          void cancel().catch(() => undefined);
          if (kind === "throw") throw new Error("Synthetic cleanup details");
          if (kind === "reject") return Promise.reject(new Error("Synthetic cleanup details"));
          return new Promise<void>(() => undefined);
        });
        release = vi.spyOn(reader, "releaseLock");
        return reader;
      });
      const work = accountBodyBytes(body, 16, 5_000, 400, controller.signal);
      const rejection = denied(work);
      await reading;
      controller.abort();
      await rejection;
      expect(release).toHaveBeenCalledTimes(1);
      expect(body.locked).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});

describe("public allowlisted URL-encoded forms (authored, NOT RUN)", () => {
  it("decodes plus/percent/UTF-8 across chunks into a null-prototype result", async () => {
    const bytes = encode("email=synthetic%40example.invalid&name=René+Test&csrf=synthetic");
    const split = bytes.indexOf(0xc3) + 1;
    const output = await boundedAccountForm(
      form(stream(bytes.slice(0, split), bytes.slice(split))),
      ["email", "name", "csrf"],
    );
    expect(output).toEqual({
      email: "synthetic@example.invalid",
      name: "René Test",
      csrf: "synthetic",
    });
    expect(Object.getPrototypeOf(output)).toBeNull();
  });

  it.each([
    "application/x-www-form-urlencoded",
    "Application/X-WWW-Form-Urlencoded; charset=UTF-8",
  ])("accepts %s", async (type) => {
    expect(await boundedAccountForm(form("csrf=", { "content-type": type }), ["csrf"])).toEqual({
      csrf: "",
    });
  });

  it.each([
    "application/json",
    "text/plain",
    "application/x-www-form-urlencoded; charset=latin1",
    "application/x-www-form-urlencoded; extra=value",
  ])("denies %s before reading", async (type) => {
    const request = form("csrf=synthetic", { "content-type": type });
    const acquire = vi.spyOn(request.body!, "getReader");
    await denied(boundedAccountForm(request, ["csrf"]), 415);
    expect(acquire).not.toHaveBeenCalled();
  });

  it.each(["", "-1", "+1", "1.5", "1e2", "16385", "999999999999999999999999"])(
    "denies declared length %s before reading",
    async (length) => {
      const request = form("csrf=synthetic", { "content-length": length });
      const acquire = vi.spyOn(request.body!, "getReader");
      await denied(boundedAccountForm(request, ["csrf"]), 413);
      expect(acquire).not.toHaveBeenCalled();
    },
  );

  it("accepts exactly 16,384 encoded bytes and denies overflow even with an understated header", async () => {
    const exact = `csrf=${"x".repeat(16_379)}`;
    expect(encode(exact).byteLength).toBe(16_384);
    expect(await boundedAccountForm(form(exact, { "content-length": "16384" }), ["csrf"])).toEqual({
      csrf: "x".repeat(16_379),
    });
    await denied(boundedAccountForm(form(`${exact}x`, { "content-length": "1" }), ["csrf"]));
    await denied(boundedAccountForm(form(`csrf=${"é".repeat(8_190)}`), ["csrf"]));
  });

  it.each([
    "",
    "csrf",
    "=value",
    "csrf=x&",
    "csrf=x&csrf=y",
    "csrf=x&%63srf=y",
    "extra=value",
    "__proto__=value",
    "constructor=value",
    "prototype=value",
    "csrf=%",
    "csrf=%GG",
    "csrf=%C3",
    "csrf=x;extra=value&extra=hidden",
  ])("denies malformed, duplicate or unallowlisted form %s", async (body) => {
    await denied(boundedAccountForm(form(body), ["csrf", "__proto__", "constructor", "prototype"]));
  });

  it("denies fatal UTF-8 errors and missing bodies", async () => {
    await denied(boundedAccountForm(form(stream(new Uint8Array([0x63, 0x3d, 0xff]))), ["c"]));
    await denied(boundedAccountForm(form(null), ["csrf"]));
  });

  it("passes Request cancellation to the real reader and discards partial form input", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const { body, cancel, reading } = watchedStream(encode("csrf=synthetic&email="));
    const request = form(body, {}, controller.signal);
    const work = boundedAccountForm(request, ["csrf", "email"]);
    const rejection = denied(work);
    await reading;
    controller.abort(new Error("Synthetic disconnect reason"));
    await rejection;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
