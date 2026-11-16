import { z } from "zod";
import { liveSample } from "./live-dashboard-contract";

/** Public project selector; broker addresses, topics and private IDs are never accepted by this interface. */
export const iotProjectSlug = z
  .string()
  .max(80)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
/** Published measurements only. Waiting conceals absent, unpublished, disabled and unverified configurations alike. */
export const iotPublicReply = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("waiting"), slug: iotProjectSlug }),
  z.strictObject({ state: z.literal("unavailable"), slug: iotProjectSlug }),
  z.strictObject({
    state: z.literal("offline"),
    slug: iotProjectSlug,
    publicationVersion: z.number().int().positive(),
  }),
  z.strictObject({
    state: z.literal("live"),
    slug: iotProjectSlug,
    publicationVersion: z.number().int().positive(),
    sample: liveSample,
    checkedAt: z.string().datetime({ offset: true }),
  }),
]);
/** Strict browser-safe response; no broker credential or private setup evidence. */
export type IotPublicReply = z.infer<typeof iotPublicReply>;
