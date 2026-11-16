/** Exercise the actual signed acquisition handler with synthetic native and broker boundaries. */
import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({
  configuration: vi.fn(),
  claim: vi.fn(),
  record: vi.fn(),
  open: vi.fn(),
  mqtt: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("./iot-configuration", () => ({ readIotConfiguration: boundary.configuration }));
vi.mock("./iot-database", () => ({ claimIotLive: boundary.claim, recordIotLive: boundary.record }));
vi.mock("./iot-envelope", () => ({ openIotConnection: boundary.open }));
vi.mock("./iot-mqtt", () => ({ readIotMqtt: boundary.mqtt }));
import { iotLiveMethodDenied, iotLivePost } from "./iot-live-http";

const origin = "https://admin.example.com",
  slug = "project-one";
const liveKey = Buffer.alloc(32, 4).toString("base64url");
const configuration = {
  appOrigin: origin,
  liveKey,
  envelopeKey: Buffer.alloc(32, 5).toString("base64url"),
};
const sample = {
  sequence: 12,
  observedAt: "2026-11-14T12:00:00Z",
  values: { room: { temperature: 23 } },
};
const claimed = {
  state: "claimed",
  slug,
  id: "11111111-1111-4111-8111-111111111111",
  version: 3,
  credentialVersion: 1,
  envelope: "synthetic-private-envelope",
  claimId: "22222222-2222-4222-8222-222222222222",
  publicationVersion: 4,
  dashboard: {
    buckets: [{ key: "room", label: "Room" }],
    widgets: [
      {
        key: "temperature",
        label: "Temperature",
        bucket: "room",
        metric: "temperature",
        display: "value",
        unit: "C",
        minimum: null,
        maximum: null,
      },
    ],
  },
  previous: null,
};
const live = {
  state: "live",
  slug,
  publicationVersion: 4,
  sample,
  checkedAt: "2026-11-14T12:00:01Z",
};

function signed(
  body = JSON.stringify({ slug }),
  options: {
    timestamp?: number;
    signature?: string;
    headers?: Record<string, string>;
    path?: string;
  } = {},
) {
  const timestamp = String(options.timestamp ?? Date.now());
  const signature =
    options.signature ??
    createHmac("sha256", Buffer.from(liveKey, "base64url"))
      .update(`${timestamp}\nPOST\n/v1/iot-live\n`)
      .update(body)
      .digest("hex");
  return new Request(`${origin}${options.path ?? "/v1/iot-live"}`, {
    method: "POST",
    body,
    headers: {
      host: "admin.example.com",
      "content-type": "application/json",
      "x-stratum-iot-timestamp": timestamp,
      "x-stratum-iot-signature": signature,
      ...options.headers,
    },
  });
}
function expectNoAcquisition() {
  expect(boundary.claim).not.toHaveBeenCalled();
  expect(boundary.open).not.toHaveBeenCalled();
  expect(boundary.mqtt).not.toHaveBeenCalled();
  expect(boundary.record).not.toHaveBeenCalled();
}
beforeEach(() => {
  vi.resetAllMocks();
  boundary.configuration.mockReturnValue(configuration);
  boundary.claim.mockResolvedValue(claimed);
  boundary.open.mockReturnValue({
    endpoint: "mqtts://broker.example.com:8883",
    topic: "private/readings",
  });
  boundary.mqtt.mockResolvedValue(sample);
  boundary.record.mockResolvedValue(live);
});

describe("signed public IoT acquisition", () => {
  it("returns only the native public receipt after a verified acquisition", async () => {
    const response = await iotLivePost(signed());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(live);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(boundary.open).toHaveBeenCalledWith(
      claimed.envelope,
      claimed.id,
      claimed.credentialVersion,
      configuration.envelopeKey,
    );
    expect(boundary.record).toHaveBeenCalledWith(
      configuration,
      slug,
      claimed.claimId,
      claimed.version,
      sample,
      expect.any(AbortSignal),
    );
  });
  it("denies a forged signature before database or broker access", async () => {
    expect((await iotLivePost(signed(undefined, { signature: "0".repeat(64) }))).status).toBe(403);
    expectNoAcquisition();
  });
  it.each([-61000, 61000])(
    "denies signatures outside the allowed time window (%i ms)",
    async (offset) => {
      expect(
        (await iotLivePost(signed(undefined, { timestamp: Date.now() + offset }))).status,
      ).toBe(403);
      expectNoAcquisition();
    },
  );
  it.each(["cookie", "origin", "authorization", "sec-fetch-site"])(
    "denies browser identity header %s before acquisition",
    async (name) => {
      expect(
        (await iotLivePost(signed(undefined, { headers: { [name]: "synthetic-browser-value" } })))
          .status,
      ).toBe(403);
      expectNoAcquisition();
    },
  );
  it.each(["/v1/iot-live?project=another", "/v1/iot-other"])(
    "denies a different request target %s",
    async (path) => {
      expect((await iotLivePost(signed(undefined, { path }))).status).toBe(403);
      expectNoAcquisition();
    },
  );
  it("denies a changed project body signed for another project", async () => {
    const original = signed(),
      signature = original.headers.get("x-stratum-iot-signature")!;
    const timestamp = Number(original.headers.get("x-stratum-iot-timestamp"));
    expect(
      (await iotLivePost(signed(JSON.stringify({ slug: "project-two" }), { signature, timestamp })))
        .status,
    ).toBe(403);
    expectNoAcquisition();
  });
  it.each([JSON.stringify({ slug, topic: "unapproved/readings" }), " ".repeat(513)])(
    "denies extra settings and oversized signed bodies",
    async (body) => {
      expect((await iotLivePost(signed(body))).status).toBe(503);
      expectNoAcquisition();
    },
  );
  it("keeps unverified or unpublished projects waiting without opening a broker", async () => {
    boundary.claim.mockResolvedValue({ state: "waiting", slug });
    expect(await (await iotLivePost(signed())).json()).toEqual({ state: "waiting", slug });
    expect(boundary.mqtt).not.toHaveBeenCalled();
    expect(boundary.open).not.toHaveBeenCalled();
    expect(boundary.record).not.toHaveBeenCalled();
  });
  it("returns waiting when publication is withdrawn during acquisition", async () => {
    boundary.record.mockResolvedValue({ state: "waiting", slug });
    expect(await (await iotLivePost(signed())).json()).toEqual({ state: "waiting", slug });
  });
  it("records a failed acquisition without fabricating a measurement", async () => {
    boundary.mqtt.mockRejectedValue(new Error("Synthetic broker failure"));
    boundary.record.mockResolvedValue({ state: "offline", slug, publicationVersion: 4 });
    expect(await (await iotLivePost(signed())).json()).toEqual({
      state: "offline",
      slug,
      publicationVersion: 4,
    });
    expect(boundary.record).toHaveBeenCalledWith(
      configuration,
      slug,
      claimed.claimId,
      claimed.version,
      null,
      expect.any(AbortSignal),
    );
  });
  it("withholds an invalid receipt containing private acquisition fields", async () => {
    boundary.record.mockResolvedValue({ ...live, envelope: claimed.envelope });
    const response = await iotLivePost(signed());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ state: "unavailable", slug });
  });
  it("returns unavailable after an uncertain database commit", async () => {
    boundary.record.mockRejectedValue(new Error("Synthetic unconfirmed commit"));
    const response = await iotLivePost(signed());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ state: "unavailable", slug });
  });
  it("performs no acquisition when configuration is unavailable or the method is HEAD", async () => {
    boundary.configuration.mockReturnValue(null);
    expect((await iotLivePost(signed())).status).toBe(503);
    const head = iotLiveMethodDenied(new Request(`${origin}/v1/iot-live`, { method: "HEAD" }));
    expect(head.status).toBe(405);
    expect(await head.text()).toBe("");
    expectNoAcquisition();
  });
});
