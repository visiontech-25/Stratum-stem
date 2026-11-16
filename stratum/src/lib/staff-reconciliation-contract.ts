import { z } from "zod";
/** Minimal own current-session denial boundary, not admission status or a replacement handle. */
export const staffReconciliationReply = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("boundary"),
    admission: z.enum(["retained", "never_admitted"]),
    sessionRevoked: z.boolean(),
  }),
  z.strictObject({
    state: z.literal("revoked"),
    privateRevoked: z.literal(true),
    providerAcknowledged: z.boolean(),
  }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
