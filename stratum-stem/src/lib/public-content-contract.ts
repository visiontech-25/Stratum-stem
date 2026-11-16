import { z } from "zod";
import { liveDashboard } from "./live-dashboard-contract";

// Independent app-local public contract. Never import the sibling admin application at runtime.
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value));
const paragraph = z
  .string()
  .min(1)
  .max(4000)
  .refine((value) => value === value.trim() && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value));
const lines = z
  .array(text(240))
  .max(12)
  .refine((values) => new Set(values).size === values.length);
/** Optional public Wokwi reference: one canonical decimal project path and 1–800 plain-text limitation characters.
 * The 24-digit ID cap is an application bound. Syntax does not prove provider availability, rights or immutable contents.
 */
const contentSimulation = z.strictObject({
  projectUrl: text(60).regex(/^https:\/\/wokwi\.com\/projects\/[1-9][0-9]{0,23}$/),
  limitations: text(800),
});
/** At most eight independent public media IDs pinned to published versions; no private IDs or URLs.
 * An absent list is legacy content with no selected media, never an inferred association.
 */
export const portfolioMediaReferences = z
  .array(
    z.strictObject({
      publicId: z
        .string()
        .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
      version: z.number().int().min(1).max(2147483646),
    }),
  )
  .max(8)
  .refine((values) => new Set(values.map((value) => value.publicId)).size === values.length);
/** Finite public content portals; contact/FAQ/media/team/legal/pricing retain independent feeds. */
export const contentPortal = z.enum([
  "copy",
  "links",
  "services",
  "courses",
  "portfolio",
  "testimonials",
]);
/** Canonical independent public slug, never an Auth identifier or arbitrary destination. */
export const contentSlug = z
  .string()
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
  .max(80);
/** Reviewed external-only link syntax, not evidence of ownership, booking or provider availability. */
export const contentLink = z.discriminatedUnion("purpose", [
  z.strictObject({
    purpose: z.enum(["academy-book", "workshop-book"]),
    url: z
      .string()
      .max(300)
      .regex(/^https:\/\/cal\.com\/[a-zA-Z0-9_-]{1,80}\/[a-zA-Z0-9_-]{1,80}$/),
  }),
  z.strictObject({
    purpose: z.literal("linkedin"),
    url: z
      .string()
      .max(300)
      .regex(/^https:\/\/www\.linkedin\.com\/company\/[a-zA-Z0-9_-]{1,100}\/$/),
  }),
  z.strictObject({
    purpose: z.literal("youtube"),
    url: z
      .string()
      .max(300)
      .regex(
        /^https:\/\/www\.youtube\.com\/(?:@[a-zA-Z0-9_.-]{1,100}|channel\/UC[a-zA-Z0-9_-]{22})$/,
      ),
  }),
]);
const common = {
  slug: contentSlug,
  title: text(160),
  summary: text(400),
  body: paragraph,
  position: z.number().int().min(0).max(999),
};
/** Plain published fields only; excludes private review evidence, authoritative payment and enrollment data. */
export const contentPublicFields = z.discriminatedUnion("portal", [
  z
    .strictObject({
      ...common,
      portal: z.literal("copy"),
      details: z.strictObject({ key: z.enum(["home.hero", "studio.intro", "academy.intro"]) }),
    })
    .refine((value) => value.slug === value.details.key.replace(".", "-")),
  z
    .strictObject({ ...common, portal: z.literal("links"), details: contentLink })
    .refine((value) => value.slug === value.details.purpose),
  z.strictObject({
    ...common,
    portal: z.literal("services"),
    details: z.strictObject({
      audience: z.enum(["studio", "academy"]),
      whoFor: text(400),
      outcomes: lines.min(1),
      action: z.enum(["question", "project", "academy", "workshop"]),
      simulation: contentSimulation.optional(),
    }),
  }),
  z
    .strictObject({
      ...common,
      portal: z.literal("courses"),
      details: z.strictObject({
        ageMin: z.number().int().min(0).max(120),
        ageMax: z.number().int().min(0).max(120),
        skill: z.enum(["beginner", "intermediate", "advanced"]),
        mode: z.enum(["online", "in_person", "hybrid"]),
        kitPolicy: z.enum(["bring_own", "separately_paid_sourcing"]),
        outcomes: lines.min(1),
        simulation: contentSimulation.optional(),
      }),
    })
    .refine((value) => value.details.ageMin <= value.details.ageMax),
  z
    .strictObject({
      ...common,
      portal: z.literal("portfolio"),
      details: z.strictObject({
        tags: lines,
        limitations: text(800),
        mediaReferences: portfolioMediaReferences.optional(),
        simulation: contentSimulation.optional(),
        dashboard: liveDashboard.optional(),
      }),
    })
    .refine((value) => !value.details.dashboard || !value.details.simulation),
  z.strictObject({
    ...common,
    portal: z.literal("testimonials"),
    details: z.strictObject({
      attribution: text(160),
      audience: z.enum(["general", "studio", "academy"]),
    }),
  }),
]);
/** Current independent published snapshot; no private record or actor identifier. */
export const publicContentRecord = z.strictObject({
  publicId: z.string().uuid(),
  version: z.number().int().min(1).max(2147483645),
  fields: contentPublicFields,
});
/** Fixed public content category. */
export type ContentPortal = z.infer<typeof contentPortal>;
/** Escaped plain-text fields and fixed reviewed links. */
export type ContentPublicFields = z.infer<typeof contentPublicFields>;
/** Published record is not proof of scope acceptance, availability or performance beyond its reviewed claim. */
export type PublicContentRecord = z.infer<typeof publicContentRecord>;
/** Actual published feed, honest empty, or disabled/unavailable; failure is not proof of withdrawal. */
export type PublicContentResult =
  { state: "published"; records: PublicContentRecord[] } | { state: "disabled" | "unavailable" };
