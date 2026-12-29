import { runtimeEnvironment } from "@/lib/runtime-environment";
import { notFound } from "next/navigation";
import { contentSlug, type ContentPortal } from "@/lib/public-content-contract";
import { readPublishedContent } from "@/lib/public-content-reader";
import { readPublishedMedia } from "@/lib/public-media-reader";
import { publicMediaConfiguration } from "@/lib/public-media-contract";
import { PublishedCaseStudyMedia } from "./published-case-study-media";
import { PublicPageShell } from "./public-page-shell";
import { LandingSection, PublicationNotice } from "./landing-section";
import { PublishedContentDetails } from "./published-content";

/** Fixed published catalogue detail renderer. Actual absence uses not-found; failed feed is not absence evidence.
 * @param portal Literal service/course/portfolio category from the route module.
 * @param slug Awaited canonical route value. Invalid/absent published slugs throw Next notFound.
 * @remarks Next streaming may affect HTTP status; no draft/identity/availability claim or arbitrary URL lookup.
 */
export async function PublishedCataloguePage({
  portal,
  slug,
}: {
  portal: Extract<ContentPortal, "services" | "courses" | "portfolio">;
  slug: string;
}) {
  const parsed = contentSlug.safeParse(slug);
  if (!parsed.success) notFound();
  const result = await readPublishedContent(portal);
  const record =
    result.state === "published"
      ? result.records.find((row) => row.fields.slug === parsed.data)
      : null;
  if (result.state === "published" && !record) notFound();
  const references =
    record?.fields.portal === "portfolio" ? record.fields.details.mediaReferences : undefined;
  const media = references?.length ? await readPublishedMedia("portfolio.media") : null;
  const base =
    portal === "services"
      ? "/services"
      : portal === "courses"
        ? "/academy/classes"
        : "/studio/portfolio";
  return (
    <PublicPageShell
      current={`${base}/${parsed.data}`}
      eyebrow="Reviewed public snapshot"
      title={record?.fields.title ?? "Published details unavailable"}
      description={
        record?.fields.summary ??
        "The current published feed could not be read; this does not establish that a record was withdrawn."
      }
    >
      <LandingSection
        id="published-details"
        eyebrow="Published only"
        title="Reviewed details"
        description="Private drafts, approval evidence and identities are excluded."
      >
        {record ? (
          <PublishedContentDetails record={record} />
        ) : (
          <PublicationNotice title="Details unavailable">
            No content, availability or absence is inferred from a disabled/unavailable reader. Try
            the catalogue separately.
          </PublicationNotice>
        )}
        {record?.fields.portal === "portfolio" && (
          <PublishedCaseStudyMedia
            references={references}
            result={media}
            imageHosts={publicMediaConfiguration(runtimeEnvironment())?.imageHosts ?? []}
          />
        )}
        <a className="text-link" href={base}>
          Back to published catalogue
        </a>
      </LandingSection>
    </PublicPageShell>
  );
}
