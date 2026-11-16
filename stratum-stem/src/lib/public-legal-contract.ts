import { z } from "zod";

/** Public customer document fields only; review references and acceptance identities are never projected. */
export const publicLegalDocument = z.strictObject({
  id: z.string().uuid(),
  kind: z.enum(["terms", "privacy"]),
  version: z.string().min(1).max(80),
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(100000),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  effectiveAt: z
    .string()
    .min(1)
    .max(64)
    .refine((value) => Number.isFinite(Date.parse(value))),
});
export type PublicLegalDocument = z.infer<typeof publicLegalDocument>;
export type PublicLegalResult =
  | { state: "disabled" }
  | { state: "unavailable" }
  | { state: "published"; documents: PublicLegalDocument[] };
export const legalDocumentId = z
  .string()
  .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
const legalTime = z
  .string()
  .min(1)
  .max(64)
  .refine((value) => Number.isFinite(Date.parse(value)));
export const publicLegalVersion = publicLegalDocument.extend({ retiredAt: legalTime.nullable() });
export const publicLegalHistory = z.strictObject({
  documents: z
    .array(
      publicLegalDocument
        .omit({ body: true, digest: true })
        .extend({ retiredAt: legalTime.nullable() }),
    )
    .max(50),
  nextCursor: legalDocumentId.nullable(),
});
export type PublicLegalHistoryResult =
  | { state: "disabled" }
  | { state: "unavailable" }
  | { state: "published"; history: z.infer<typeof publicLegalHistory> };
export type PublicLegalVersionResult =
  | { state: "disabled" }
  | { state: "unavailable" }
  | { state: "published"; document: z.infer<typeof publicLegalVersion> | null };

/** Default-off public document projection/presentation gates; reading never records legal acceptance. */
export function publicLegalEnabled(
  environment: Readonly<Record<string, string | undefined>>,
): boolean {
  return (
    environment.PUBLIC_LEGAL_PROJECTION_REVIEWED === "true" &&
    environment.PUBLIC_LEGAL_PRESENTATION_REVIEWED === "true"
  );
}
