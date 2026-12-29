import type { Metadata } from "next";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { PublishedLegal } from "@/components/published-legal";
import { TermsScrollBox } from "@/components/terms-scroll-box";
import { readPublishedLegal } from "@/lib/public-legal-reader";
import { buildPageMetadata } from "@/lib/seo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata: Metadata = buildPageMetadata({
  title: "Customer Terms & Service Agreement",
  description:
    "Review Stratum Stem’s published customer terms covering Engineering Studio projects, Academy courses, kit policies, and scope agreements.",
  path: "/terms",
});

/** Current published customer terms and quick scrollable overview; rendering never records acceptance. */
export default async function TermsPage() {
  const result = await readPublishedLegal();
  return (
    <PublicPageShell
      current="/terms"
      eyebrow="Legal documents"
      title="Customer terms"
      description="Review our current published customer terms and plain-language summary below."
    >
      <LandingSection
        id="terms-publication"
        eyebrow="Published document"
        title="Current customer terms"
        description="Approved versioned wording appears here whenever published; reading this page never records acceptance."
      >
        <PublishedLegal result={result} kind="terms" />
        <TermsScrollBox id="terms-page-summary" />
        <div className="button-row public-actions">
          <a className="button button-outline" href="/privacy">
            Read privacy notice
          </a>
          <a className="text-link" href="/account/settings">
            Settings &amp; policies
          </a>
          <a className="text-link" href="/account">
            Customer account
          </a>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
