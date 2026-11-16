import { z } from "zod";
import { liveDashboard, liveSample } from "./live-dashboard-contract";

const id = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]{36}$/);
const version = z.number().int().min(0).max(2147483644);
const reference = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value));

/** Private broker settings for one project. Only verified TLS/WSS and an exact, non-wildcard topic are accepted.
 * Endpoint syntax is checked here; the transport separately resolves and pins a public address before connecting.
 * Username/password are write-only browser inputs and never enter public content, receipts or logs.
 */
export const iotConnection = z.strictObject({
  endpoint: z
    .string()
    .min(1)
    .max(300)
    .refine((value) => {
      try {
        const url = new URL(value);
        return (
          value === value.trim() &&
          !/[\s\\]/.test(value) &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash &&
          /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,63}$/.test(
            url.hostname,
          ) &&
          ((url.protocol === "mqtts:" && url.port === "8883" && ["", "/"].includes(url.pathname)) ||
            (url.protocol === "wss:" &&
              ["", "443", "8884"].includes(url.port) &&
              ["/mqtt", "/"].includes(url.pathname)))
        );
      } catch {
        return false;
      }
    }),
  topic: z
    .string()
    .min(1)
    .max(200)
    .refine(
      (value) =>
        value === value.trim() &&
        !/[+#\u0000-\u0020\u007f]/.test(value) &&
        !value.startsWith("$") &&
        !value.startsWith("/") &&
        !value.endsWith("/") &&
        !value.includes("//"),
    ),
  username: z
    .string()
    .min(1)
    .max(128)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value)),
  password: z
    .string()
    .min(1)
    .max(256)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value)),
});
/** Validated private settings; never serialize to a public response. */
export type IotConnection = z.infer<typeof iotConnection>;

/** Browser requests select one existing portfolio record and the freshly read connection version. */
export const iotInput = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("configure"),
    id,
    version,
    connection: iotConnection,
    reviewReference: reference,
  }),
  z.strictObject({ kind: z.literal("verify"), id, version, reviewReference: reference }),
  z.strictObject({ kind: z.literal("disable"), id, version, reviewReference: reference }),
]);
/** Server-built exact command. Encryption and an actual fresh MQTT sample precede own-TOTP binding. */
export const iotCommand = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("configure"),
    id,
    version,
    envelope: z.string().regex(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{22}$/),
    reviewReference: reference,
  }),
  z.strictObject({
    kind: z.literal("verify"),
    id,
    version,
    dashboard: liveDashboard,
    sample: liveSample,
    reviewReference: reference,
  }),
  z.strictObject({ kind: z.literal("disable"), id, version, reviewReference: reference }),
]);
/** Native command carrying no plaintext credential; one proof authorizes this command once. */
export type IotCommand = z.infer<typeof iotCommand>;
/** Server-only native snapshot. The sealed envelope must be removed before sending a browser receipt. */
export const iotStored = z.strictObject({
  id,
  version,
  dashboard: liveDashboard,
  configured: z.boolean(),
  enabled: z.boolean(),
  verified: z.boolean(),
  envelope: z.string().max(4200).nullable(),
  credentialVersion: version,
  sample: liveSample.nullable(),
});
/** Private admin receipt, deliberately excluding both the password and sealed credentials. */
export const iotAdminRecord = iotStored.omit({ envelope: true, credentialVersion: true }).extend({
  endpoint: z.string().max(300).nullable(),
  topic: z.string().max(200).nullable(),
});
/** Bounded admin outcome. Unknown writes must be inspected with a new read, never automatically replayed. */
export const iotAdminReply = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("record"), record: iotAdminRecord }),
  z.strictObject({ state: z.literal("committed"), record: iotAdminRecord }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
