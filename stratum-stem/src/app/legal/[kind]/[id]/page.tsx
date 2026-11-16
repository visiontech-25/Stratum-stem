import { notFound } from "next/navigation";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { PublishedLegal } from "@/components/published-legal";
import { legalDocumentId } from "@/lib/public-legal-contract";
import { readLegalVersion } from "@/lib/public-legal-reader";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Published customer document version",
  robots: { index: false, follow: false },
};

/** Exact immutable customer legal version; known missing differs from an unavailable projection.
 * @param params Canonical public document ID and customer kind; staff kinds/invalid identifiers are denied.
 */
export default async function LegalVersionPage({
  params,
}: {
  params: Promise<{ kind: string; id: string }>;
}) {
  const { kind, id } = await params;
  if ((kind !== "terms" && kind !== "privacy") || !legalDocumentId.safeParse(id).success)
    notFound();
  const result = await readLegalVersion(kind, id);
  if (result.state === "published" && result.document === null) notFound();
  return (
    <PublicPageShell
      current={`/${kind}`}
      eyebrow="Published customer document version"
      title="Immutable document version"
      description="This version can be retired; always consult the current document and applicable identity-bound policy before accepting terms."
    >
      <LandingSection
        id="legal-version"
        eyebrow="Version record"
        title="Published document text"
        description="The original plain text and SHA-256 identifier are retained, never rewritten from editor drafts."
      >
        {result.state === "published" && result.document ? (
          <>
            <p role="status">
              {result.document.retiredAt === null
                ? "This published document has not been retired."
                : `Historical document: retired ${new Date(result.document.retiredAt).toISOString()}. It is not the current onboarding document.`}
            </p>
            <PublishedLegal
              result={{ state: "published", documents: [result.document] }}
              kind={kind}
            />
          </>
        ) : (
          <p role="status">
            {result.state === "disabled"
              ? "Published legal version access is disabled pending review."
              : "This document version could not be retrieved or validated. Missing content is not confirmed."}
          </p>
        )}
        <div className="button-row public-actions">
          <a className="text-link" href={`/${kind}`}>
            Current customer {kind}
          </a>
          <a className="text-link" href={`/legal/${kind}/history`}>
            Published version history
          </a>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
