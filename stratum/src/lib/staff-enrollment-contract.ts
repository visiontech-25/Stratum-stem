import { z } from "zod";
const id = z.string().uuid();
/** Server-selected durable initial-enrollment transitions; never factor reset or arbitrary identity assignment. */
export const staffEnrollmentCommand = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("reserve"), id, version: z.literal(0) }),
  z.strictObject({ kind: z.literal("attach"), id, version: z.literal(1), factorId: id }),
  z.strictObject({ kind: z.literal("verify"), id, version: z.literal(2) }),
  z.strictObject({ kind: z.literal("bind"), id, version: z.literal(3), challengeId: id }),
  z.strictObject({ kind: z.literal("finish"), id, version: z.literal(4), challengeId: id }),
]);
/** Native reservation evidence; a reserved/attempted state never authorizes provider repetition. */
export const staffEnrollmentReply = z.discriminatedUnion("state", [
  z.strictObject({ state: z.literal("eligible") }),
  z
    .strictObject({
      state: z.literal("enrollment"),
      id,
      version: z.number().int().min(1).max(5),
      phase: z.enum(["reserved", "unverified", "verification_attempted", "challenged", "verified"]),
      factorId: id.nullable(),
      challengeId: id.nullable(),
    })
    .refine(
      (reply) =>
        reply.version ===
          (
            {
              reserved: 1,
              unverified: 2,
              verification_attempted: 3,
              challenged: 4,
              verified: 5,
            } as const
          )[reply.phase] &&
        (reply.phase === "reserved") === (reply.factorId === null) &&
        ["challenged", "verified"].includes(reply.phase) === (reply.challengeId !== null),
    ),
  z.strictObject({ state: z.literal("denied") }),
  z.strictObject({ state: z.literal("unknown") }),
]);
/** Private one-response manual setup data; provider QR/URI is deliberately not exposed or interpreted. */
export const staffEnrollmentSetup = z.strictObject({
  state: z.literal("setup"),
  id,
  version: z.literal(2),
  factorId: id,
  secret: z.string().regex(/^[A-Z2-7]{16,128}$/),
});
