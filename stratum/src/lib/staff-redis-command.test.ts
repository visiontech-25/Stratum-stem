import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestDenied } from "./request-security";
import { staffRedisCommand } from "./staff-redis-command";
import type { StaffRuntimeConfiguration } from "./staff-runtime-configuration";

vi.mock("server-only", () => ({}));

// Real response streams/UTF-8/JSON parsing; synthetic fetch and abort signal.
// Authored, NOT RUN. No Upstash, actual timeout, network, or failover evidence.
const configuration = {
  rateLimitUrl: "https://synthetic.upstash.io",
  rateLimitToken: "synthetic-unused-token",
} as StaffRuntimeConfiguration; // Only the transport's consumed fields are modeled.
const command = ["EVAL", "synthetic-fixed-script", 1, "synthetic-opaque-key", 600] as const;
const fetchMock = vi.fn<typeof fetch>();
let signal: AbortSignal;
let timeout: ReturnType<typeof vi.spyOn>;

function streamed(chunks: Uint8Array[], failure?: Error) {
  let index = 0;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (index < chunks.length) controller.enqueue(chunks[index++]);
        else if (failure) controller.error(failure);
        else controller.close();
      },
    }),
  );
  const body = response.body!;
  const reader = body.getReader();
  const read = vi.spyOn(reader, "read");
  const cancel = vi.spyOn(reader, "cancel");
  const release = vi.spyOn(reader, "releaseLock");
  vi.spyOn(body, "getReader").mockReturnValue(reader);
  return { response, body, read, cancel, release };
}
function bytes(value: string) {
  return new TextEncoder().encode(value);
}
async function unavailable() {
  const error = await staffRedisCommand(configuration, command).catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(RequestDenied);
  expect(error).toMatchObject({
    status: 503,
    name: "RequestDenied",
    message: "This request could not be accepted.",
  });
  expect(String(error)).not.toContain(configuration.rateLimitUrl);
  expect(String(error)).not.toContain(configuration.rateLimitToken);
  expect(String(error)).not.toContain("synthetic dependency detail");
  expect(fetchMock).toHaveBeenCalledTimes(1);
}

beforeEach(() => {
  vi.resetAllMocks();
  signal = new AbortController().signal;
  timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(signal);
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("bounded shared Redis command transport (synthetic upstream)", () => {
  it.each([0, 1] as const)(
    "forwards the exact one-attempt request and accepts numeric %s",
    async (result) => {
      const tracked = streamed([bytes(JSON.stringify({ result }))]);
      fetchMock.mockResolvedValueOnce(tracked.response);
      await expect(staffRedisCommand(configuration, command)).resolves.toBe(result);
      expect(timeout).toHaveBeenCalledExactlyOnceWith(2500);
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(configuration.rateLimitUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${configuration.rateLimitToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(command),
        cache: "no-store",
        redirect: "error",
        signal,
      });
      expect(tracked.cancel).toHaveBeenCalledTimes(1);
      expect(tracked.release).toHaveBeenCalledTimes(1);
      expect(tracked.body.locked).toBe(false);
    },
  );

  it.each([
    ["missing", {}],
    ["provider error", { result: 1, error: "synthetic dependency detail" }],
    ["null error", { result: 1, error: null }],
    ["unknown", { result: 2 }],
    ["string one", { result: "1" }],
    ["string zero", { result: "0" }],
    ["null result", { result: null }],
    ["boolean", { result: true }],
    ["array", [1]],
    ["null body", null],
    ["scalar", 1],
  ])("denies %s replies without disclosing diagnostics", async (_label, reply) => {
    const tracked = streamed([bytes(JSON.stringify(reply))]);
    fetchMock.mockResolvedValueOnce(tracked.response);
    await unavailable();
    expect(tracked.cancel).toHaveBeenCalledTimes(1);
    expect(tracked.release).toHaveBeenCalledTimes(1);
  });

  it.each([401, 429, 500, 503])(
    "denies HTTP %s without reading upstream diagnostics",
    async (status) => {
      const response = new Response("synthetic dependency detail", { status });
      const getReader = vi.spyOn(response.body!, "getReader");
      fetchMock.mockResolvedValueOnce(response);
      await unavailable();
      expect(getReader).not.toHaveBeenCalled();
    },
  );
  it("denies an absent body", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null));
    await unavailable();
  });
  it.each(["", "{", "synthetic dependency detail"])(
    "denies malformed JSON %j after reader cleanup",
    async (body) => {
      const tracked = streamed([bytes(body)]);
      fetchMock.mockResolvedValueOnce(tracked.response);
      await unavailable();
      expect(tracked.cancel).toHaveBeenCalledTimes(1);
      expect(tracked.release).toHaveBeenCalledTimes(1);
    },
  );
  it("rejects invalid UTF-8 instead of decoding with replacements", async () => {
    const tracked = streamed([
      bytes('{"result":1,"ignored":"'),
      new Uint8Array([0xc3, 0x28]),
      bytes('"}'),
    ]);
    fetchMock.mockResolvedValueOnce(tracked.response);
    await unavailable();
    expect(tracked.release).toHaveBeenCalledTimes(1);
  });
  it("assembles split UTF-8 and JSON within the aggregate bound", async () => {
    const body = bytes('{"result":1,"ignored":"é"}');
    const split = body.indexOf(0xc3) + 1;
    const tracked = streamed([body.slice(0, 2), body.slice(2, split), body.slice(split)]);
    fetchMock.mockResolvedValueOnce(tracked.response);
    await expect(staffRedisCommand(configuration, command)).resolves.toBe(1);
    expect(tracked.cancel).toHaveBeenCalledTimes(1);
    expect(tracked.release).toHaveBeenCalledTimes(1);
  });
  it("accepts exactly 2048 response bytes", async () => {
    const body = '{"result":1}' + " ".repeat(2048 - '{"result":1}'.length);
    fetchMock.mockResolvedValueOnce(streamed([bytes(body)]).response);
    await expect(staffRedisCommand(configuration, command)).resolves.toBe(1);
  });
  it.each(["single", "aggregate"] as const)(
    "denies an oversized %s body and stops reading",
    async (kind) => {
      const tracked = streamed(
        kind === "single"
          ? [new Uint8Array(2049), bytes("unread")]
          : [new Uint8Array(1024), new Uint8Array(1025), bytes("unread")],
      );
      fetchMock.mockResolvedValueOnce(tracked.response);
      await unavailable();
      expect(tracked.read).toHaveBeenCalledTimes(kind === "single" ? 1 : 2);
      expect(tracked.cancel).toHaveBeenCalledTimes(1);
      expect(tracked.release).toHaveBeenCalledTimes(1);
    },
  );
  it("releases an errored stream even when reader cancellation rejects", async () => {
    const tracked = streamed([bytes('{"result":')], new Error("synthetic dependency detail"));
    fetchMock.mockResolvedValueOnce(tracked.response);
    await unavailable();
    expect(tracked.cancel).toHaveBeenCalledTimes(1);
    expect(tracked.release).toHaveBeenCalledTimes(1);
    expect(tracked.body.locked).toBe(false);
  });
  it.each([
    new Error("synthetic dependency detail"),
    new DOMException("synthetic dependency detail", "TimeoutError"),
    new DOMException("synthetic dependency detail", "AbortError"),
  ])("denies a network/timeout rejection without retry", async (failure) => {
    fetchMock.mockRejectedValueOnce(failure);
    await unavailable();
    expect(timeout).toHaveBeenCalledExactlyOnceWith(2500);
  });
});
