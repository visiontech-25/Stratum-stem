import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { iotConnection } from "./iot-contract";
import { liveDashboard } from "./live-dashboard-contract";
import { acceptIotSample } from "./iot-telemetry";
import { sealIotConnection, openIotConnection } from "./iot-envelope";
import { publicIotAddress } from "./iot-mqtt";

const connection = {
  endpoint: "wss://example.s1.eu.hivemq.cloud:8884/mqtt",
  topic: "project-one/readings",
  username: "test-reader",
  password: "synthetic-test-password",
};
const id = "11111111-1111-4111-8111-111111111111",
  key = Buffer.alloc(32, 7).toString("base64url");
const dashboard = liveDashboard.parse({
  buckets: [{ key: "tank", label: "Tank" }],
  widgets: [
    {
      key: "level",
      label: "Level",
      bucket: "tank",
      metric: "level",
      display: "gauge",
      unit: "%",
      minimum: 0,
      maximum: 100,
    },
  ],
});
const now = Date.parse("2026-11-14T12:00:00Z");
const sample = { observedAt: "2026-11-14T11:59:59Z", sequence: 12, values: { tank: { level: 0 } } };

describe("private MQTT project boundary", () => {
  it("accepts configurable TLS/WSS endpoints and rejects plaintext, credentials-in-URL and wildcard topics", () => {
    expect(iotConnection.safeParse(connection).success).toBe(true);
    expect(
      iotConnection.safeParse({ ...connection, endpoint: "mqtts://broker.example.com:8883" })
        .success,
    ).toBe(true);
    for (const endpoint of [
      "ws://broker.example.com:8884/mqtt",
      "wss://user:pass@broker.example.com/mqtt",
      "wss://127.0.0.1/mqtt",
      "wss://broker.example.com/mqtt?token=value",
      "mqtts://broker.example.com:22",
    ]) {
      expect(iotConnection.safeParse({ ...connection, endpoint }).success).toBe(false);
    }
    for (const topic of ["project/#", "+/readings", "$SYS/status", "project/ /data"])
      expect(iotConnection.safeParse({ ...connection, topic }).success).toBe(false);
  });
  it("keeps credentials encrypted and binds them to the exact project and credential generation", () => {
    const envelope = sealIotConnection(connection, id, 1, key);
    expect(envelope).not.toContain(connection.password);
    expect(openIotConnection(envelope, id, 1, key)).toEqual(connection);
    expect(() => openIotConnection(envelope, id, 2, key)).toThrow();
    expect(() =>
      openIotConnection(envelope, "22222222-2222-4222-8222-222222222222", 1, key),
    ).toThrow();
    expect(() =>
      openIotConnection(envelope, id, 1, Buffer.alloc(32, 8).toString("base64url")),
    ).toThrow();
  });
  it("requires actual fresh, complete, typed measurements and preserves a legitimate zero", () => {
    expect(acceptIotSample(sample, dashboard, now, null).values.tank.level).toBe(0);
    for (const invalid of [
      { ...sample, values: {} },
      { ...sample, values: { tank: { level: false } } },
      { ...sample, values: { tank: { level: 101 } } },
      { ...sample, values: { tank: { level: 0, private: 1 } } },
      { ...sample, observedAt: "2026-11-14T11:59:30Z" },
      { ...sample, observedAt: "2026-11-14T12:00:01Z" },
    ]) {
      expect(() => acceptIotSample(invalid, dashboard, now, null)).toThrow();
    }
    expect(() => acceptIotSample(sample, dashboard, now, sample)).toThrow();
    expect(() => acceptIotSample({ ...sample, sequence: 13 }, dashboard, now, sample)).toThrow();
  });
  it("blocks internal and reserved destinations before any socket opens", () => {
    for (const address of [
      "0.0.0.0",
      "127.0.0.1",
      "10.2.3.4",
      "100.64.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "192.168.1.1",
      "192.0.2.1",
      "198.19.1.1",
      "198.51.100.1",
      "203.0.113.1",
      "224.0.0.1",
      "::1",
    ])
      expect(publicIotAddress(address)).toBe(false);
    expect(publicIotAddress("1.1.1.1")).toBe(true);
  });
});
