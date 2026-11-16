import { afterEach, describe, expect, it, vi } from "vitest";
import { staffBoundedJson } from "./staff-browser-http";

// Authored, NOT RUN. Synthetic fetch/streams/abort: not browser clocks or server rollback.
const endpoint = "/auth/csrf";
const options = { method: "GET" };
const encode = (text: string) => new TextEncoder().encode(text);
function reply(
  text = '{"ok":true}',
  headers: HeadersInit = { "content-type": "application/json" },
) {
  return new Response(encode(text), { headers });
}
function read(signal = new AbortController().signal) {
  return staffBoundedJson(endpoint, options, signal);
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("bounded private JSON transport", () => {
  it("forces private transport policy while retaining the caller's fixed operation", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply());
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    const body = new URLSearchParams({ csrf: "synthetic" });
    expect(
      await staffBoundedJson(
        "/auth/cancel",
        {
          method: "POST",
          body,
          credentials: "include",
          cache: "force-cache",
          redirect: "follow",
          referrerPolicy: "unsafe-url",
        },
        controller.signal,
      ),
    ).toEqual({ status: 200, body: { ok: true } });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      "/auth/cancel",
      expect.objectContaining({
        method: "POST",
        body,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        referrerPolicy: "no-referrer",
        signal: controller.signal,
      }),
    );
  });
  it.each([undefined, "text/html", "application/problem+json", "application/json; charset=latin1"])(
    "rejects unsupported MIME %s",
    async (mime) => {
      const headers = new Headers();
      if (mime !== undefined) headers.set("content-type", mime);
      const fetch = vi.fn().mockResolvedValueOnce(reply("{}", headers));
      vi.stubGlobal("fetch", fetch);
      await expect(read()).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
  it.each(["", "-1", "1.5", "65537", "999999999999999999999"])(
    "rejects declared length %s before acquiring a reader",
    async (length) => {
      const response = reply("{}", {
        "content-type": "application/json",
        "content-length": length,
      });
      const reader = vi.spyOn(response.body!, "getReader");
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(response));
      await expect(read()).rejects.toThrow();
      expect(reader).not.toHaveBeenCalled();
    },
  );
  it("accepts exactly 65536 streamed bytes and measures UTF-8 bytes rather than characters", async () => {
    const text = JSON.stringify({ value: "x".repeat(65_524) });
    expect(encode(text).byteLength).toBe(65_536);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(reply(text)));
    expect(await read()).toEqual({ status: 200, body: { value: "x".repeat(65_524) } });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(reply(JSON.stringify({ value: "é".repeat(32_763) }))),
    );
    await expect(read()).rejects.toThrow();
  });
  it("decodes split multibyte UTF-8 and rejects malformed JSON, UTF-8 and nonobject replies", async () => {
    const bytes = encode('{"name":"é"}');
    const split = bytes.indexOf(0xc3) + 1;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, split));
        controller.enqueue(bytes.slice(split));
        controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(stream, { headers: { "content-type": "Application/JSON; charset=UTF-8" } }),
        ),
    );
    expect(await read()).toEqual({ status: 200, body: { name: "é" } });
    expect(stream.locked).toBe(false);
    for (const text of ["", "{", "{}{}", "null", "[]", '"text"', "1"]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(reply(text)));
      await expect(read()).rejects.toThrow();
    }
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(new Uint8Array([0xff]), { headers: { "content-type": "application/json" } }),
        ),
    );
    await expect(read()).rejects.toThrow();
  });
  it("rejects redirected or absent-body responses with no retry", async () => {
    const redirected = reply();
    Object.defineProperty(redirected, "redirected", { value: true });
    for (const response of [
      redirected,
      new Response(null, { headers: { "content-type": "application/json" } }),
    ]) {
      const fetch = vi.fn().mockResolvedValueOnce(response);
      vi.stubGlobal("fetch", fetch);
      await expect(read()).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });
  it("settles abort while fetch ignores it and cancels a late response body", async () => {
    const waiting = deferred<Response>();
    const fetch = vi.fn().mockReturnValueOnce(waiting.promise);
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    const operation = read(controller.signal);
    const denied = expect(operation).rejects.toThrow();
    controller.abort();
    await denied;
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ cancel });
    waiting.resolve(new Response(stream, { headers: { "content-type": "application/json" } }));
    await Promise.resolve();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("settles an aborted read even when stream cancellation never settles", async () => {
    const entered = deferred<void>();
    const never = new Promise<void>(() => {});
    const cancel = vi.fn(() => never);
    const stream = new ReadableStream<Uint8Array>({
      pull() {
        entered.resolve();
      },
      cancel,
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(stream, { headers: { "content-type": "application/json" } }),
        ),
    );
    const controller = new AbortController();
    const operation = read(controller.signal);
    const denied = expect(operation).rejects.toThrow();
    await entered.promise;
    controller.abort();
    await denied;
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(stream.locked).toBe(false);
  });
  it("does not fetch for an already aborted request", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const controller = new AbortController();
    controller.abort();
    await expect(read(controller.signal)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});
