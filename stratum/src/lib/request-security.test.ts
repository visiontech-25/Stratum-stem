import { afterEach, describe, expect, it, vi } from "vitest";
import {
  boundedForm,
  newCsrfToken,
  RequestDenied,
  requireCsrf,
  requireHost,
  requireMutationOrigin,
  safeReturn,
  validCsrfToken,
} from "./request-security";

const origin = "https://admin.example.invalid";
const secret = "synthetic-csrf-secret-for-source-tests-only";
function mutation(
  headers: Record<string, string> = {},
  method = "POST",
  url = `${origin}/auth/admit`,
) {
  return new Request(url, {
    method,
    headers: { host: "admin.example.invalid", origin, "sec-fetch-site": "same-origin", ...headers },
  });
}
function form(
  body: string | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array> | null,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
) {
  return new Request(`${origin}/auth/admit`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body,
    signal,
    duplex: "half",
  } as RequestInit & { duplex: "half" });
}
const encode = (value: string) => new TextEncoder().encode(value);
function streamed(...chunks: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(source) {
      for (const chunk of chunks) source.enqueue(chunk);
      source.close();
    },
  });
}
function stalled(partial?: string) {
  let started!: () => void;
  const reading = new Promise<void>((resolve) => {
    started = resolve;
  });
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(source) {
      if (partial) source.enqueue(encode(partial));
    },
    cancel,
  });
  const controller = new AbortController();
  const request = form(body, {}, controller.signal);
  const acquire = request.body!.getReader.bind(request.body!);
  vi.spyOn(request.body!, "getReader").mockImplementation(() => {
    const reader = acquire();
    const next = reader.read.bind(reader);
    let calls = 0;
    vi.spyOn(reader, "read").mockImplementation(() => {
      calls += 1;
      if (calls === (partial ? 2 : 1)) started();
      return next();
    });
    return reader;
  });
  return { body, request, controller, reading, cancel };
}
async function denial(work: Promise<unknown>, status = 400) {
  await expect(work).rejects.toMatchObject({
    name: "RequestDenied",
    status,
    message: "This request could not be accepted.",
  });
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("private request boundaries", () => {
  it("requires the exact URL origin and raw Host; forwarded assertions confer no trust", () => {
    expect(() => requireHost(mutation(), origin)).not.toThrow();
    for (const host of [
      "other.example.invalid",
      "admin.example.invalid:443",
      "ADMIN.example.invalid",
      "",
    ]) {
      expect(() =>
        requireHost(mutation({ host, "x-forwarded-host": "admin.example.invalid" }), origin),
      ).toThrow();
    }
    expect(() =>
      requireHost(mutation({}, "POST", "https://other.example.invalid/auth/admit"), origin),
    ).toThrow();
  });
  it("rejects GET, missing/cross-origin Origin and cross-site credentialed POST", () => {
    expect(() => requireMutationOrigin(mutation(), origin)).not.toThrow();
    expect(() => requireMutationOrigin(mutation({}, "GET"), origin)).toThrow();
    const invalidHeaders: Record<string, string>[] = [
      { origin: "" },
      { origin: "https://public.example.invalid" },
      { "sec-fetch-site": "same-site" },
      { "sec-fetch-site": "cross-site" },
    ];
    for (const headers of invalidHeaders) {
      expect(() => requireMutationOrigin(mutation(headers), origin)).toThrow();
    }
  });
  it("accepts only an authentic matching double-submit nonce", () => {
    const token = newCsrfToken(secret);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/);
    expect(validCsrfToken(token, secret)).toBe(true);
    expect(() => requireCsrf(token, token, secret)).not.toThrow();
    for (const invalid of [
      undefined,
      "",
      token.slice(1),
      newCsrfToken("different-synthetic-secret"),
    ]) {
      expect(() => requireCsrf(invalid, token, secret)).toThrow();
    }
    expect(() => requireCsrf(token, newCsrfToken(secret), secret)).toThrow();
    expect(validCsrfToken(token, "wrong-secret")).toBe(false);
  });
  it("never accepts a caller-selected return URL", () => {
    for (const value of [
      null,
      undefined,
      "https://other.example.invalid",
      "//other.example.invalid",
      "/login",
      "/sessions?next=other",
    ]) {
      expect(safeReturn(value)).toBe("/sessions");
    }
  });
  it("bounds fields, duplicates, type and actual bytes independent of declared length", async () => {
    await expect(boundedForm(form("csrf=nonce&code=123456"), ["csrf", "code"])).resolves.toEqual({
      csrf: "nonce",
      code: "123456",
    });
    for (const body of [
      "csrf=one&csrf=two",
      "csrf=one&role=owner",
      "csrf=one&__proto__=injected",
    ]) {
      await expect(boundedForm(form(body), ["csrf", "code"])).rejects.toMatchObject({
        status: 400,
      });
    }
    await expect(
      boundedForm(form("csrf=x", { "content-type": "application/json" }), ["csrf"]),
    ).rejects.toMatchObject({ status: 415 });
    await expect(
      boundedForm(form("csrf=x", { "content-length": "8193" }), ["csrf"]),
    ).rejects.toMatchObject({ status: 413 });
    await expect(
      boundedForm(form("csrf=" + "a".repeat(8192), { "content-length": "1" }), ["csrf"]),
    ).rejects.toMatchObject({ status: 413 });
    await expect(boundedForm(form(new Uint8Array([0xff])), ["csrf"])).rejects.toMatchObject({
      status: 400,
    });
  });
});

// Real private form boundary and native streams with synthetic read/cleanup/timer seams.
// Authored, NOT RUN; no real disconnect, provider/database cancellation or rollback proof.
describe("private inbound form cancellation and bounds (authored, NOT RUN)", () => {
  it("accepts exactly 8,192 encoded bytes across chunks and removes its owned timer/listener", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const text = `csrf=${"x".repeat(8_187)}`;
    const bytes = encode(text);
    const body = streamed(bytes.slice(0, 17), bytes.slice(17));
    const request = form(body, { "content-length": "8192" }, controller.signal);
    const remove = vi.spyOn(request.signal, "removeEventListener");
    expect(bytes.byteLength).toBe(8_192);
    expect(await boundedForm(request, ["csrf"])).toEqual({ csrf: "x".repeat(8_187) });
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    controller.abort(); // Later cancellation cannot change the completed result.
  });

  it("preserves private URLSearchParams decoding across a split UTF-8 sequence", async () => {
    const bytes = encode("csrf=synthetic&name=René+Test");
    const split = bytes.indexOf(0xc3) + 1;
    expect(
      await boundedForm(form(streamed(bytes.slice(0, split), bytes.slice(split))), [
        "csrf",
        "name",
      ]),
    ).toEqual({ csrf: "synthetic", name: "René Test" });
    await denial(boundedForm(form("csrf=x&%63srf=y"), ["csrf"]));
  });

  it.each(["", "-1", "+1", "1.5", "1e2", "8193"])(
    "denies declared length %s before reader acquisition",
    async (length) => {
      const request = form("csrf=x", { "content-length": length });
      const acquire = vi.spyOn(request.body!, "getReader");
      await denial(boundedForm(request, ["csrf"]), 413);
      expect(acquire).not.toHaveBeenCalled();
    },
  );

  it("measures aggregate UTF-8 bytes independently of an understated declared length", async () => {
    const body = streamed(encode("csrf="), encode("é".repeat(4_094)));
    await denial(boundedForm(form(body, { "content-length": "1" }), ["csrf"]), 413);
    expect(body.locked).toBe(false);
  });

  it("denies missing or externally locked input without releasing somebody else's reader", async () => {
    await denial(boundedForm(form(null), ["csrf"]));
    const body = streamed(encode("csrf=x"));
    const request = form(body);
    const reader = body.getReader();
    await denial(boundedForm(request, ["csrf"]));
    expect(body.locked).toBe(true);
    reader.releaseLock();
  });

  it("sanitizes a reader-acquisition failure before installing a timer", async () => {
    vi.useFakeTimers();
    const request = form("csrf=x");
    vi.spyOn(request.body!, "getReader").mockImplementation(() => {
      throw new Error("Synthetic acquisition detail");
    });
    await denial(boundedForm(request, ["csrf"]));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("denies already-aborted input without acquiring or cancelling its reader", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    controller.abort(new Error("Synthetic abort detail"));
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const request = form(body, {}, controller.signal);
    const acquire = vi.spyOn(request.body!, "getReader");
    await denial(boundedForm(request, ["csrf"]));
    expect(acquire).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    expect(body.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([undefined, "csrf=synthetic&code="])(
    "discards cancelled stalled input after %s",
    async (partial) => {
      vi.useFakeTimers();
      const { body, request, controller, reading, cancel } = stalled(partial);
      const remove = vi.spyOn(request.signal, "removeEventListener");
      const work = boundedForm(request, ["csrf", "code"]);
      const rejected = denial(work);
      await reading;
      controller.abort(new Error("Synthetic disconnect detail"));
      await rejected;
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(body.locked).toBe(false);
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([false, true])(
    "denies cancellation around read settlement, including done=%s, rather than delivering a form",
    async (done) => {
      const controller = new AbortController();
      const body = done ? streamed() : streamed(encode("csrf=x"));
      const request = form(body, {}, controller.signal);
      const acquire = request.body!.getReader.bind(request.body!);
      vi.spyOn(request.body!, "getReader").mockImplementation(() => {
        const reader = acquire();
        const next = reader.read.bind(reader);
        vi.spyOn(reader, "read").mockImplementationOnce(() => {
          const pending = next();
          // Queue abort after the read promise's reactions, before the waiting continuation.
          void pending.then(() => queueMicrotask(() => controller.abort()));
          return pending;
        });
        return reader;
      });
      await denial(boundedForm(request, ["csrf"]));
      expect(body.locked).toBe(false);
    },
  );

  it("retains one five-second deadline with status 408, without extending it on chunk arrival", async () => {
    vi.useFakeTimers();
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        source = controller;
      },
      cancel,
    });
    const request = form(body);
    const remove = vi.spyOn(request.signal, "removeEventListener");
    const work = boundedForm(request, ["csrf"]);
    const rejected = denial(work, 408);
    await vi.advanceTimersByTimeAsync(4_000);
    source.enqueue(encode("csrf=partial"));
    await vi.advanceTimersByTimeAsync(999);
    expect(body.locked).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sanitizes a failed stream read and releases the owned lock", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(source) {
        source.error(new Error("Synthetic read detail"));
      },
    });
    await denial(boundedForm(form(body), ["csrf"]));
    expect(body.locked).toBe(false);
  });

  it.each(["throw", "reject", "pending"] as const)(
    "does not expose or await %s cancellation cleanup",
    async (kind) => {
      vi.useFakeTimers();
      const controller = new AbortController();
      let started!: () => void;
      const reading = new Promise<void>((resolve) => {
        started = resolve;
      });
      const body = new ReadableStream<Uint8Array>();
      const request = form(body, {}, controller.signal);
      const acquire = request.body!.getReader.bind(request.body!);
      const release = vi.fn();
      vi.spyOn(request.body!, "getReader").mockImplementation(() => {
        const reader = acquire();
        const next = reader.read.bind(reader);
        const cancel = reader.cancel.bind(reader);
        const unlock = reader.releaseLock.bind(reader);
        vi.spyOn(reader, "read").mockImplementation(() => {
          started();
          return next();
        });
        vi.spyOn(reader, "cancel").mockImplementation(() => {
          void cancel().catch(() => undefined);
          if (kind === "throw") throw new Error("Synthetic cleanup detail");
          if (kind === "reject") return Promise.reject(new Error("Synthetic cleanup detail"));
          return new Promise<void>(() => undefined);
        });
        vi.spyOn(reader, "releaseLock").mockImplementation(() => {
          release();
          unlock();
        });
        return reader;
      });
      const work = boundedForm(request, ["csrf"]);
      const rejected = denial(work);
      await reading;
      controller.abort();
      await rejected;
      expect(release).toHaveBeenCalledTimes(1);
      expect(body.locked).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each([false, true])(
    "suppresses release failure without replacing accepted=%s semantics",
    async (accepted) => {
      const body = streamed(encode(accepted ? "csrf=x" : "unexpected=x"));
      const request = form(body);
      const acquire = request.body!.getReader.bind(request.body!);
      vi.spyOn(request.body!, "getReader").mockImplementation(() => {
        const reader = acquire();
        const unlock = reader.releaseLock.bind(reader);
        vi.spyOn(reader, "releaseLock").mockImplementation(() => {
          unlock();
          throw new Error("Synthetic release detail");
        });
        return reader;
      });
      if (accepted) expect(await boundedForm(request, ["csrf"])).toEqual({ csrf: "x" });
      else await denial(boundedForm(request, ["csrf"]));
      expect(body.locked).toBe(false);
    },
  );

  it("uses the fixed private denial contract rather than a cancellation reason", () => {
    expect(new RequestDenied(408)).toMatchObject({
      name: "RequestDenied",
      status: 408,
      message: "This request could not be accepted.",
    });
  });
});
