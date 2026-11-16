import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ lookup: vi.fn(), connect: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: mocks.lookup }));
vi.mock("mqtt", () => ({ connect: mocks.connect }));
import { readIotMqtt } from "./iot-mqtt";
import { liveDashboard } from "./live-dashboard-contract";

const settings = {
  endpoint: "wss://test-broker.example.com:8884/mqtt",
  topic: "project-two/telemetry",
  username: "synthetic-reader",
  password: "synthetic-password",
};
const dashboard = liveDashboard.parse({
  buckets: [{ key: "room", label: "Room" }],
  widgets: [
    {
      key: "temperature",
      bucket: "room",
      metric: "temperature",
      label: "Temperature",
      display: "value",
      unit: "C",
      minimum: null,
      maximum: null,
    },
  ],
});
function deviceSample() {
  return {
    observedAt: new Date(Date.now() - 1000).toISOString(),
    sequence: 1,
    values: { room: { temperature: 21 } },
  };
}
class Client extends EventEmitter {
  stream = Object.assign(new EventEmitter(), { destroy: vi.fn() });
  end = vi.fn(() => {
    this.emit("close");
    return this;
  });
  denied = false;
  subscribe = vi.fn(
    (
      topic: string,
      _options: unknown,
      callback: (error: Error | null, granted: { topic: string; qos: number }[]) => void,
    ) => {
      this.emit("message", topic, Buffer.from(JSON.stringify(deviceSample())));
      callback(null, [{ topic, qos: this.denied ? 128 : 0 }]);
    },
  );
  connect() {
    queueMicrotask(() => this.emit("connect"));
    return this;
  }
}
beforeEach(() => {
  mocks.lookup.mockReset().mockResolvedValue([{ address: "1.1.1.1", family: 4 }]);
  mocks.connect.mockReset();
});
describe("bounded MQTT transport", () => {
  it("uses private settings, verified TLS, an exact subscription and no reconnect, then closes after a genuine sample", async () => {
    const client = new Client();
    mocks.connect.mockReturnValue(client);
    const sample = await readIotMqtt(settings, dashboard, null, new AbortController().signal);
    expect(sample.values.room.temperature).toBe(21);
    const [endpoint, options] = mocks.connect.mock.calls[0];
    expect(endpoint).toBe(settings.endpoint);
    expect(options.rejectUnauthorized).toBe(true);
    expect(options.reconnectPeriod).toBe(0);
    expect(options.clean).toBe(true);
    expect(options.wsOptions.followRedirects).toBe(false);
    expect(options.properties.maximumPacketSize).toBe(32768);
    expect(client.subscribe).toHaveBeenCalledWith(settings.topic, { qos: 0 }, expect.any(Function));
    expect(client.end).toHaveBeenCalledWith(true);
    const callback = vi.fn();
    options.lookup("test-broker.example.com", {}, callback);
    expect(callback).toHaveBeenCalledWith(null, "1.1.1.1", 4);
  });
  it("does not accept an early retained sample if SUBACK denies the subscription", async () => {
    const client = new Client();
    client.denied = true;
    mocks.connect.mockReturnValue(client);
    await expect(
      readIotMqtt(settings, dashboard, null, new AbortController().signal),
    ).rejects.toThrow("IoT sample unavailable");
    expect(client.end).toHaveBeenCalledWith(true);
  });
  it("denies mixed public/private DNS answers before opening a socket", async () => {
    mocks.lookup.mockResolvedValue([
      { address: "1.1.1.1", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ]);
    await expect(
      readIotMqtt(settings, dashboard, null, new AbortController().signal),
    ).rejects.toThrow();
    expect(mocks.connect).not.toHaveBeenCalled();
  });
  it("aborted requests do no DNS or broker work", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(readIotMqtt(settings, dashboard, null, controller.signal)).rejects.toThrow();
    expect(mocks.lookup).not.toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
  });
});
