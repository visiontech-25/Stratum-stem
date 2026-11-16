import "server-only";
import { lookup as resolveHost } from "node:dns/promises";
import type { LookupFunction } from "node:net";
import { checkServerIdentity, type ConnectionOptions } from "node:tls";
import { randomUUID } from "node:crypto";
import { connect, type IClientOptions, type MqttClient } from "mqtt";
import { iotConnection, type IotConnection } from "./iot-contract";
import { acceptIotSample } from "./iot-telemetry";
import type { LiveDashboard, LiveSample } from "./live-dashboard-contract";

/** Accept only globally routable IPv4 destinations; local, metadata, documentation and multicast ranges are denied.
 * @param address DNS-returned dotted IPv4 address, never an unchecked URL host.
 * @returns Whether the transport may pin this address; IPv6 is deliberately unsupported in this version.
 */
export function publicIotAddress(address: string): boolean {
  if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(address)) return false;
  const [a, b, c, d] = address.split(".").map(Number);
  return (
    [a, b, c, d].every((value) => value >= 0 && value <= 255) &&
    ![0, 10, 127].includes(a) &&
    a < 224 &&
    !(a === 100 && b >= 64 && b <= 127) &&
    !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) &&
    !(a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
    !(a === 203 && b === 0 && c === 113)
  );
}

/** Read one fresh sample through a short-lived MQTT.js connection; never publishes or actuates hardware.
 * @param settings Private, validated endpoint/account/exact telemetry topic; use a broker-enforced subscribe-only account.
 * @param dashboard Current reviewed layout; all metrics must match it.
 * @param previous Last accepted sample, or null for initial verification.
 * @param signal Owning request lifetime; abort closes the socket and disables all retries.
 * @returns One actual observation within eight seconds; rejects generically on TLS, ACL, DNS, payload or timeout failure.
 * @remarks DNS is pinned after public-address validation, certificates verify the original hostname, redirects are denied.
 * Retained samples are accepted only with their original fresh timestamp; duplicates never refresh freshness.
 */
export async function readIotMqtt(
  settings: IotConnection,
  dashboard: LiveDashboard,
  previous: LiveSample | null,
  signal: AbortSignal,
): Promise<LiveSample> {
  const configuration = iotConnection.parse(settings),
    url = new URL(configuration.endpoint);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  let client: MqttClient | undefined, cancel: (() => void) | undefined;
  try {
    if (deadline.aborted) throw new Error("IoT read unavailable.");
    const resolved = await Promise.race([
      resolveHost(url.hostname, { all: true, family: 4 }),
      new Promise<never>((_, reject) => {
        cancel = () => reject(new Error("IoT read unavailable."));
        deadline.addEventListener("abort", cancel, { once: true });
      }),
    ]);
    if (cancel) deadline.removeEventListener("abort", cancel);
    if (
      deadline.aborted ||
      !resolved.length ||
      resolved.some((result) => !publicIotAddress(result.address))
    )
      throw new Error("IoT destination unavailable.");
    const address = resolved[0].address;
    const lookup: LookupFunction = (_hostname, options, callback) => {
      if (typeof options === "object" && options.all) callback(null, [{ address, family: 4 }]);
      else callback(null, address, 4);
    };
    return await new Promise<LiveSample>((resolve, reject) => {
      let complete = false,
        subscribed = false,
        bytes = 0,
        messages = 0;
      let candidate: LiveSample | undefined;
      const finish = (sample?: LiveSample) => {
        if (complete) return;
        complete = true;
        if (cancel) deadline.removeEventListener("abort", cancel);
        client?.end(true);
        if (sample) resolve(sample);
        else reject(new Error("IoT sample unavailable."));
      };
      cancel = () => finish();
      deadline.addEventListener("abort", cancel, { once: true });
      if (deadline.aborted) {
        finish();
        return;
      }
      // MQTT.js forwards these Node TLS options to tls.connect; its base interface lists only a subset.
      const options: IClientOptions & ConnectionOptions = {
        username: configuration.username,
        password: configuration.password,
        protocolVersion: 5,
        clientId: `stratum-${randomUUID()}`,
        clean: true,
        reconnectPeriod: 0,
        connectTimeout: 5000,
        keepalive: 0,
        resubscribe: false,
        queueQoSZero: false,
        manualConnect: true,
        properties: { maximumPacketSize: 32768, receiveMaximum: 1, sessionExpiryInterval: 0 },
        lookup,
        rejectUnauthorized: true,
        servername: url.hostname,
        checkServerIdentity: (_host, certificate) => checkServerIdentity(url.hostname, certificate),
        wsOptions: {
          lookup,
          rejectUnauthorized: true,
          maxPayload: 32768,
          followRedirects: false,
          perMessageDeflate: false,
        },
      };
      client = connect(configuration.endpoint, options);
      client.on("error", () => finish());
      client.on("close", () => finish());
      client.on("connect", () => {
        if (complete || deadline.aborted) {
          finish();
          return;
        }
        client!.subscribe(configuration.topic, { qos: 0 }, (error, granted) => {
          if (
            error ||
            granted?.length !== 1 ||
            granted[0].topic !== configuration.topic ||
            granted[0].qos !== 0
          ) {
            finish();
            return;
          }
          subscribed = true;
          if (candidate) {
            try {
              finish(acceptIotSample(candidate, dashboard, Date.now(), previous));
            } catch {
              candidate = undefined;
            }
          }
        });
      });
      client.on("message", (topic, payload) => {
        if (complete) return;
        if (
          ++messages > 8 ||
          topic !== configuration.topic ||
          payload.byteLength > 8192 ||
          deadline.aborted
        ) {
          finish();
          return;
        }
        try {
          const sample = acceptIotSample(
            JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload)),
            dashboard,
            Date.now(),
            previous,
          );
          if (subscribed) finish(sample);
          else candidate = sample;
        } catch {
          /* Retained stale/duplicate samples may precede a fresh publish within the same bounded read. */
        }
      });
      client.connect();
      client.stream.prependListener("data", (chunk: Buffer) => {
        bytes += chunk.byteLength;
        if (bytes > 65536) {
          client?.stream.destroy();
          finish();
        }
      });
    });
  } finally {
    if (cancel) deadline.removeEventListener("abort", cancel);
    client?.end(true);
  }
}
