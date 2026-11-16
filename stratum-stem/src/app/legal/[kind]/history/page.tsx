import { notFound } from "next/navigation";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { LegalHistory } from "@/components/legal-history";
import { legalDocumentId } from "@/lib/public-legal-contract";
import { readLegalHistory } from "@/lib/public-legal-reader";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Published customer document history",
  robots: { index: false, follow: false },
};

/** Published customer legal metadata with explicit keyset pagination; no acceptance or identity lookup.
 * @param params Promise containing only the public customer terms/privacy kind.
 * @param searchParams Optional canonical before cursor; all other/duplicate query fields are denied.
 */
export default async function LegalHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ kind: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { kind } = await params,
    query = await searchParams;
  if (kind !== "terms" && kind !== "privacy") notFound();
  if (
    Object.keys(query).some((key) => key !== "before") ||
    (query.before !== undefined &&
      (typeof query.before !== "string" || !legalDocumentId.safeParse(query.before).success))
  )
    notFound();
  const result = await readLegalHistory(
    kind,
    typeof query.before === "string" ? query.before : null,
  );
  return (
    <PublicPageShell
      current={`/${kind}`}
      eyebrow="Published customer documents"
      title={`${kind === "terms" ? "Terms" : "Privacy notice"} version history`}
      description="Published immutable versions only; this is not your private acceptance history."
    >
      <LandingSection
        id="legal-history"
        eyebrow="Version history"
        title="Published versions"
        description="Each page lists at most 50 versions; opening older pages is explicit."
      >
        <LegalHistory kind={kind} result={result} />
        <a className="text-link" href={`/${kind}`}>
          Current customer {kind}
        </a>
      </LandingSection>
    </PublicPageShell>
  );
}
