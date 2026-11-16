import { z } from "zod";

export const publicProfileId = z
  .string()
  .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
const version = z.number().int().min(1).max(2147483644);
export const professionalLink = z.strictObject({
  label: z.string().trim().min(1).max(60),
  url: z.string().min(1).max(2048),
});
export const ownProfileFields = z.strictObject({
  fullName: z.string().trim().min(1).max(120),
  title: z.string().trim().max(120),
  bio: z.string().trim().max(2000),
  photoUrl: z.string().max(2048).nullable(),
  skills: z.array(z.string().trim().min(1).max(80)).max(20),
  links: z.array(professionalLink).max(10),
  optIn: z.boolean(),
});
export const profileCommand = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("save_own"), version, fields: ownProfileFields }),
  z.strictObject({ kind: z.literal("withdraw_own"), version }),
  z.strictObject({
    kind: z.enum(["approve", "publish", "withdraw"]),
    publicId: publicProfileId,
    version,
    position: z.number().int().min(0).max(999),
    reviewReference: z.string().trim().min(1).max(200),
  }),
]);
export type ProfileCommand = z.infer<typeof profileCommand>;
// Empty existing fields are returned honestly before the member authors a complete profile.
export const ownProfileProjection = z.strictObject({
  publicId: publicProfileId,
  version: z.number().int().min(1).max(2147483645),
  fields: ownProfileFields.extend({ fullName: z.string().max(120) }),
  state: z.enum(["draft", "approved", "published", "withdrawn"]),
  published: z.boolean(),
  editorial: z.strictObject({
    position: z.number().int().min(0).max(999),
    reviewReference: z.string().min(1).max(200).nullable(),
  }),
});
export const profileReply = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("own"), profile: ownProfileProjection }),
  z.strictObject({
    state: z.literal("team"),
    profiles: z.array(ownProfileProjection).max(500),
    truncated: z.boolean(),
  }),
  z.strictObject({ state: z.literal("committed"), profile: ownProfileProjection }),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
