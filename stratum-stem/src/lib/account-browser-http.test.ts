import { afterEach, describe, expect, it, vi } from "vitest";
import { accountBoundedJson } from "./account-browser-http";
import { AccountResponseInvalid } from "./account-response-contract";

const endpoint = "/api/account/csrf";
const options = { method: "GET", headers: { Accept: "application/json" } };
function read(signal = new AbortController().signal, milliseconds = 8_000) {
  return accountBoundedJson(endpoint, options, signal, milliseconds);
}
function response(
  body: string | Uint8Array = '{"state":"prepared"}',
  headers: HeadersInit = { "content-type": "application/json" },
  status = 200,
) {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(typeof body === "string" ? new TextEncoder().encode(body) : body);
      controller.close();
    },
  });
  return new Response(stream, { headers, status });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((accept, deny) => {
    resolve = accept;
    reject = deny;
  });
  return { promise, resolve, reject };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Real local Web streams with synthetic fetch/cleanup/timing. Authored, NOT RUN;
// no physical network shutdown, browser scheduling, server effects or rollback evidence.
describe("account transport cancellation settlement and cleanup boundaries", () => {
  const cleanupModes = ["pending", "rejected", "thrown"] as const;
  function unreadResponse() {
    return new Response(new ReadableStream<Uint8Array>(), {
      headers: { "content-type": "application/json" },
    });
  }
  function cleanup(body: ReadableStream<Uint8Array>, mode: (typeof cleanupModes)[number]) {
    const cancel = vi.spyOn(body, "cancel");
    if (mode === "pending") cancel.mockImplementation(() => new Promise<void>(() => undefined));
    else if (mode === "rejected") cancel.mockRejectedValue(new Error("synthetic-private-cleanup"));
    else
      cancel.mockImplementation(() => {
        throw new Error("synthetic-private-cleanup");
      });
    return cancel;
  }

  it.each(
    (["caller", "deadline"] as const).flatMap((boundary) =>
      cleanupModes.map((mode) => ({ boundary, mode })),
    ),
  )(
    "cancels one unread late body after $boundary despite $mode cleanup",
    async ({ boundary, mode }) => {
      vi.useFakeTimers();
      const caller = new AbortController();
      const pending = deferred<Response>();
      const fetch = vi.fn().mockReturnValueOnce(pending.promise);
      vi.stubGlobal("fetch", fetch);
      const remove = vi.spyOn(caller.signal, "removeEventListener");
      const work = read(caller.signal);
      const denied = expect(work).rejects.toBeInstanceOf(AccountResponseInvalid);
      if (boundary === "caller") caller.abort();
      else await vi.advanceTimersByTimeAsync(8_000);
      await denied;
      expect(vi.getTimerCount()).toBe(0);
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
      const late = unreadResponse();
      const cancel = cleanup(late.body!, mode);
      const acquire = vi.spyOn(late.body!, "getReader");
      pending.resolve(late);
      await pending.promise;
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(acquire).not.toHaveBeenCalled();
      expect(late.body!.locked).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect((fetch.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
      caller.abort();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(["caller", "deadline"] as const)(
    "contains a late fetch rejection after %s without retry",
    async (boundary) => {
      vi.useFakeTimers();
      const caller = new AbortController();
      const pending = deferred<Response>();
      const fetch = vi.fn().mockReturnValueOnce(pending.promise);
      vi.stubGlobal("fetch", fetch);
      const work = read(caller.signal);
      const denied = expect(work).rejects.toBeInstanceOf(AccountResponseInvalid);
      if (boundary === "caller") caller.abort();
      else await vi.advanceTimersByTimeAsync(8_000);
      await denied;
      pending.reject(new Error("synthetic-private-late-fetch"));
      await pending.promise.catch(() => undefined);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      expect((fetch.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
    },
  );

  const earlyFailures = ["redirect", "mime", "length", "acquisition"] as const;
  it.each(earlyFailures.flatMap((failure) => cleanupModes.map((mode) => ({ failure, mode }))))(
    "cleans the unread $failure-denied body despite $mode cleanup without replacing denial",
    async ({ failure, mode }) => {
      vi.useFakeTimers();
      const caller = new AbortController();
      const supplied = unreadResponse();
      const cancel = cleanup(supplied.body!, mode);
      const acquire = vi.spyOn(supplied.body!, "getReader");
      const acquisitionFailure = new Error("synthetic-private-reader-acquisition");
      if (failure === "redirect") Object.defineProperty(supplied, "redirected", { value: true });
      if (failure === "mime") supplied.headers.set("content-type", "text/html");
      if (failure === "length") supplied.headers.set("content-length", "16385");
      if (failure === "acquisition")
        acquire.mockImplementation(() => {
          throw acquisitionFailure;
        });
      const fetch = vi.fn().mockResolvedValueOnce(supplied);
      vi.stubGlobal("fetch", fetch);
      const work = read(caller.signal);
      if (failure === "acquisition") await expect(work).rejects.toBe(acquisitionFailure);
      else await expect(work).rejects.toBeInstanceOf(AccountResponseInvalid);
      expect(acquire).toHaveBeenCalledTimes(failure === "acquisition" ? 1 : 0);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      expect(caller.signal.aborted).toBe(false);
      expect((fetch.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
    },
  );

  it("denies an abort in fetch settlement before acquiring a reader and cancels once", async () => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const supplied = unreadResponse();
    const acquire = vi.spyOn(supplied.body!, "getReader");
    const cancel = vi.spyOn(supplied.body!, "cancel");
    const fetch = vi.fn().mockImplementationOnce(() => {
      const settled = Promise.resolve(supplied);
      void settled.then(() => caller.abort()); // Queued before the transport's settlement handlers.
      return settled;
    });
    vi.stubGlobal("fetch", fetch);
    await expect(read(caller.signal)).rejects.toBeInstanceOf(AccountResponseInvalid);
    expect(acquire).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["chunk", "done"] as const)(
    "denies caller abort in %s read settlement rather than accepting JSON",
    async (stage) => {
      vi.useFakeTimers();
      const caller = new AbortController();
      const supplied = response();
      const nativeAcquire = supplied.body!.getReader.bind(supplied.body!);
      let release!: ReturnType<typeof vi.spyOn>;
      let cancel!: ReturnType<typeof vi.spyOn>;
      vi.spyOn(supplied.body!, "getReader").mockImplementation(() => {
        const reader = nativeAcquire();
        const nativeRead = reader.read.bind(reader);
        cancel = vi.spyOn(reader, "cancel");
        release = vi.spyOn(reader, "releaseLock");
        vi.spyOn(reader, "read").mockImplementation(() => {
          const pending = nativeRead();
          void pending.then((part) => {
            if ((stage === "done") === part.done) caller.abort();
          });
          return pending;
        });
        return reader;
      });
      const fetch = vi.fn().mockResolvedValueOnce(supplied);
      vi.stubGlobal("fetch", fetch);
      await expect(read(caller.signal)).rejects.toBeInstanceOf(AccountResponseInvalid);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledTimes(1);
      expect(supplied.body!.locked).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(
    (["success", "failure"] as const).flatMap((outcome) =>
      (["cancel", "release", "both"] as const).map((method) => ({ outcome, method })),
    ),
  )(
    "preserves $outcome and final abort when reader $method cleanup throws synchronously",
    async ({ outcome, method }) => {
      vi.useFakeTimers();
      const caller = new AbortController();
      const supplied = response();
      const nativeAcquire = supplied.body!.getReader.bind(supplied.body!);
      const readFailure = new Error("synthetic-private-read-failure");
      let nativeRelease!: () => void;
      let cancel!: ReturnType<typeof vi.spyOn>;
      let release!: ReturnType<typeof vi.spyOn>;
      vi.spyOn(supplied.body!, "getReader").mockImplementation(() => {
        const reader = nativeAcquire();
        nativeRelease = reader.releaseLock.bind(reader);
        cancel = vi.spyOn(reader, "cancel");
        release = vi.spyOn(reader, "releaseLock");
        if (method !== "release")
          cancel.mockImplementation(() => {
            throw new Error("synthetic-private-cancel");
          });
        if (method !== "cancel")
          release.mockImplementation(() => {
            throw new Error("synthetic-private-release");
          });
        if (outcome === "failure") vi.spyOn(reader, "read").mockRejectedValueOnce(readFailure);
        return reader;
      });
      const remove = vi.spyOn(caller.signal, "removeEventListener");
      const fetch = vi.fn().mockResolvedValueOnce(supplied);
      vi.stubGlobal("fetch", fetch);
      const work = read(caller.signal);
      if (outcome === "success")
        await expect(work).resolves.toEqual({ status: 200, body: { state: "prepared" } });
      else await expect(work).rejects.toBe(readFailure);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledTimes(1);
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
      expect(vi.getTimerCount()).toBe(0);
      expect((fetch.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
      expect(caller.signal.aborted).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(1);
      // A throwing release seam cannot establish actual unlock; dispose this synthetic fixture only.
      nativeRelease();
    },
  );
});

describe("bounded account JSON transport (mocked fetch; execution deferred)", () => {
  it("overrides unsafe caller transport settings while preserving the fixed caller's method, body and headers", async () => {
    const controller = new AbortController();
    const unsafeController = new AbortController();
    const body = new URLSearchParams({ csrf: "synthetic" });
    const fetch = vi.fn().mockResolvedValueOnce(response());
    vi.stubGlobal("fetch", fetch);
    expect(
      await accountBoundedJson(
        "/api/account/password",
        {
          method: "POST",
          body,
          headers: { Accept: "application/json" },
          credentials: "include",
          cache: "force-cache",
          redirect: "follow",
          referrerPolicy: "unsafe-url",
          signal: unsafeController.signal,
        },
        controller.signal,
        30_000,
      ),
    ).toEqual({ status: 200, body: { state: "prepared" } });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, supplied] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/account/password");
    expect(supplied.body).toBe(body);
    expect(supplied).toMatchObject({
      method: "POST",
      headers: { Accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
    expect(supplied.signal).toBeInstanceOf(AbortSignal);
    expect(supplied.signal).not.toBe(controller.signal);
    expect(supplied.signal).not.toBe(unsafeController.signal);
    expect(supplied.signal?.aborted).toBe(true); // Completed transport resources are disposed.
    expect(controller.signal.aborted).toBe(false);
    expect(unsafeController.signal.aborted).toBe(false);
  });

  it("decodes multichunk JSON including UTF-8 characters split between chunks", async () => {
    const bytes = new TextEncoder().encode('{"name":"é"}');
    const split = bytes.indexOf(0xc3) + 1;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, split));
        controller.enqueue(bytes.slice(split));
        controller.close();
      },
    });
    const fetch = vi.fn().mockResolvedValueOnce(
      new Response(stream, {
        status: 202,
        headers: { "content-type": "Application/JSON; charset=UTF-8" },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    expect(await read()).toEqual({ status: 202, body: { name: "é" } });
    expect(stream.locked).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("accepts exactly 16,384 streamed bytes with or without a declared size", async () => {
    const body = JSON.stringify("x".repeat(16_382));
    expect(new TextEncoder().encode(body).byteLength).toBe(16_384);
    for (const declared of [undefined, "16384"]) {
      const headers = new Headers({ "content-type": "application/json" });
      if (declared !== undefined) headers.set("content-length", declared);
      const fetch = vi.fn().mockResolvedValueOnce(response(body, headers));
      vi.stubGlobal("fetch", fetch);
      expect(await read()).toEqual({ status: 200, body: "x".repeat(16_382) });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects missing, non-JSON and unsupported content types", async () => {
    for (const type of [
      undefined,
      "text/html",
      "text/plain",
      "application/problem+json",
      "application/json; charset=iso-8859-1",
      "application/json; extra=value",
    ]) {
      const headers = new Headers();
      if (type !== undefined) headers.set("content-type", type);
      const fetch = vi.fn().mockResolvedValueOnce(response("{}", headers));
      vi.stubGlobal("fetch", fetch);
      await expect(read()).rejects.toBeInstanceOf(AccountResponseInvalid);
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects a redirected response even when its body and headers appear valid", async () => {
    const redirected = response();
    Object.defineProperty(redirected, "redirected", { value: true });
    const fetch = vi.fn().mockResolvedValueOnce(redirected);
    vi.stubGlobal("fetch", fetch);
    await expect(read()).rejects.toBeInstanceOf(AccountResponseInvalid);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed or oversized declared lengths before acquiring a body reader", async () => {
    for (const declared of ["", "-1", "+2", "1.5", "1e2", "16385", "999999999999999999999999999"]) {
      const supplied = response("{}", {
        "content-type": "application/json",
        "content-length": declared,
      });
      const getReader = vi.spyOn(supplied.body!, "getReader");
      const fetch = vi.fn().mockResolvedValueOnce(supplied);
      vi.stubGlobal("fetch", fetch);
      await expect(read()).rejects.toBeInstanceOf(AccountResponseInvalid);
      expect(getReader).not.toHaveBeenCalled();
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("requires a response body instead of accepting an empty successful shell", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { headers: { "content-type": "application/json" } }),
      );
    vi.stubGlobal("fetch", fetch);
    await expect(read()).rejects.toBeInstanceOf(AccountResponseInvalid);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("enforces the streamed byte limit independently of absent or misleading content-length", async () => {
    for (const declared of [undefined, "2"]) {
      const headers = new Headers({ "content-type": "application/json" });
      if (declared !== undefined) headers.set("content-length", declared);
      const cancel = vi.fn();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('"' + "x".repeat(8_191)));
          controller.enqueue(new TextEncoder().encode("x".repeat(8_192) + '"'));
        },
        cancel,
      });
      const fetch = vi.fn().mockResolvedValueOnce(new Response(stream, { headers }));
      vi.stubGlobal("fetch", fetch);
      await expect(read()).rejects.toBeInstanceOf(AccountResponseInvalid);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(stream.locked).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("measures encoded bytes rather than string characters", async () => {
    const body = JSON.stringify("é".repeat(8_192));
    expect(body.length).toBeLessThan(16_384);
    expect(new TextEncoder().encode(body).byteLength).toBeGreaterThan(16_384);
    const fetch = vi.fn().mockResolvedValueOnce(response(body));
    vi.stubGlobal("fetch", fetch);
    await expect(read()).rejects.toBeInstanceOf(AccountResponseInvalid);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("uses fatal UTF-8 decoding and rejects truncated or invalid sequences", async () => {
    for (const bytes of [
      new Uint8Array([0x22, 0xc3, 0x22]),
      new Uint8Array([0x22, 0xff, 0x22]),
      new Uint8Array([0x22, 0xe2, 0x82]),
    ]) {
      const fetch = vi.fn().mockResolvedValueOnce(response(bytes));
      vi.stubGlobal("fetch", fetch);
      await expect(read()).rejects.toBeInstanceOf(TypeError);
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects empty, malformed and trailing JSON without accepting a partial reply", async () => {
    for (const body of ["", " ", "not-json", '{"state":', "{}{}"]) {
      const fetch = vi.fn().mockResolvedValueOnce(response(body));
      vi.stubGlobal("fetch", fetch);
      await expect(read()).rejects.toBeInstanceOf(SyntaxError);
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it("does not fetch for a pre-aborted caller and disposes timers and the caller listener", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    controller.abort();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(read(controller.signal)).rejects.toBeInstanceOf(AccountResponseInvalid);
    expect(fetch).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("bounds a fetch that never settles and ignores AbortSignal", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockImplementation(() => new Promise(() => undefined));
    vi.stubGlobal("fetch", fetch);
    const work = read();
    const rejected = expect(work).rejects.toBeInstanceOf(AccountResponseInvalid);
    await vi.advanceTimersByTimeAsync(8_000);
    await rejected;
    expect((fetch.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("propagates explicit caller abort without waiting for an uncooperative fetch or retrying", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fetch = vi.fn().mockImplementation(() => new Promise(() => undefined));
    vi.stubGlobal("fetch", fetch);
    const work = read(controller.signal);
    const rejected = expect(work).rejects.toBeInstanceOf(AccountResponseInvalid);
    controller.abort();
    await rejected;
    expect((fetch.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds a stalled body read and cancels and unlocks the acquired reader", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"state":'));
      },
      cancel,
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(stream, { headers: { "content-type": "application/json" } }),
      );
    vi.stubGlobal("fetch", fetch);
    const work = read();
    const rejected = expect(work).rejects.toBeInstanceOf(AccountResponseInvalid);
    await vi.advanceTimersByTimeAsync(8_000);
    await rejected;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(stream.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("cancels an acquired body reader on explicit abort without claiming POST rollback", async () => {
    const controller = new AbortController();
    const cancel = vi.fn();
    let started!: () => void;
    const reading = new Promise<void>((resolve) => {
      started = resolve;
    });
    const stream = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>(() => undefined);
      },
      cancel,
    });
    const getReader = stream.getReader.bind(stream);
    vi.spyOn(stream, "getReader").mockImplementation(() => {
      const reader = getReader();
      const next = reader.read.bind(reader);
      vi.spyOn(reader, "read").mockImplementation(() => {
        started();
        return next();
      });
      return reader;
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(stream, { headers: { "content-type": "application/json" } }),
      );
    vi.stubGlobal("fetch", fetch);
    const work = accountBoundedJson(
      "/api/account/password",
      { method: "POST" },
      controller.signal,
      30_000,
    );
    const rejected = expect(work).rejects.toBeInstanceOf(AccountResponseInvalid);
    await reading;
    expect(stream.locked).toBe(true);
    controller.abort();
    await rejected;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(stream.locked).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not turn asynchronous reader-cleanup rejection into an unhandled transport failure", async () => {
    vi.useFakeTimers();
    const cancel = vi.fn().mockRejectedValue(new Error("synthetic-cleanup-failure"));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"state":'));
      },
      cancel,
    });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(stream, { headers: { "content-type": "application/json" } }),
      );
    vi.stubGlobal("fetch", fetch);
    const work = read();
    const rejected = expect(work).rejects.toBeInstanceOf(AccountResponseInvalid);
    await vi.advanceTimersByTimeAsync(8_000);
    await rejected;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(stream.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("releases timers, listeners and internal transport state after ordinary completion", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const fetch = vi.fn().mockResolvedValueOnce(response());
    vi.stubGlobal("fetch", fetch);
    await read(controller.signal);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
    expect((fetch.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true);
    controller.abort();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves fetch and stream failures while disposing transport resources without retry", async () => {
    vi.useFakeTimers();
    const fetchFailure = new Error("synthetic-network-failure");
    const fetch = vi.fn().mockRejectedValueOnce(fetchFailure);
    vi.stubGlobal("fetch", fetch);
    await expect(read()).rejects.toBe(fetchFailure);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    const streamFailure = new Error("synthetic-stream-failure");
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(streamFailure);
      },
    });
    const failingRead = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(stream, { headers: { "content-type": "application/json" } }),
      );
    vi.stubGlobal("fetch", failingRead);
    await expect(read()).rejects.toBe(streamFailure);
    expect(stream.locked).toBe(false);
    expect(failingRead).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
