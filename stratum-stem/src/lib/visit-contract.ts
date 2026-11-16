import { z } from "zod";

/** Coarse public destinations only; never send query strings, private identifiers or a referrer. */
export const visitRoute = z.enum([
  "home",
  "studio",
  "academy",
  "services",
  "courses",
  "proof",
  "contact",
  "visit",
  "demo",
  "legal",
]);
/** Descriptive client/session estimates only. No classification is authentication or a unique-person count. */
export const visitClassification = z.enum(["anonymous", "signed_in", "unknown"]);
/** One consented page observation, with a fresh UUID for delivery deduplication, not a persistent visitor ID.
 * occurredAt is an ISO instant, accepted only within ten minutes; newVisit marks a tab's 30-minute activity window.
 * The exact current privacy digest binds optional consent. Unknown fields, private routes and identities deny parsing.
 */
export const visitEvent = z.strictObject({
  eventId: z
    .string()
    .uuid()
    .regex(/^[a-f0-9-]{36}$/),
  occurredAt: z.string().max(40).datetime({ offset: true }),
  route: visitRoute,
  classification: visitClassification,
  newVisit: z.boolean(),
  privacyDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
/** Minimal durable receipt; an unknown outcome is never retried automatically. */
export const visitReceipt = z.strictObject({
  state: z.literal("recorded"),
  eventId: z.string().uuid(),
  receivedAt: z.string().max(40).datetime({ offset: true }),
});
/** Sanitized optional visit observation; contains no account, contact, network or browser identity. */
export type VisitEvent = z.infer<typeof visitEvent>;

/** Maps exact public paths to coarse categories. Private/detail/unknown paths are not measured.
 * @param pathname Path only, supplied by the router; query/hash are ignored before this boundary.
 * @returns Approved category, or null to exclude the page entirely.
 */
export function coarseVisitRoute(pathname: string): z.infer<typeof visitRoute> | null {
  const routes: Record<string, z.infer<typeof visitRoute>> = {
    "/": "home",
    "/studio": "studio",
    "/studio/brief": "studio",
    "/academy": "academy",
    "/academy/book": "academy",
    "/services": "services",
    "/courses": "courses",
    "/portfolio": "proof",
    "/testimonials": "proof",
    "/contact": "contact",
    "/workshop-visit": "visit",
    "/demo": "demo",
    "/privacy": "legal",
    "/terms": "legal",
  };
  return Object.hasOwn(routes, pathname) ? routes[pathname] : null;
}
