import type { Metadata } from "next";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { PublishedLegal } from "@/components/published-legal";
import { readPublishedLegal } from "@/lib/public-legal-reader";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata: Metadata = { title: "Customer terms" };

/** Current published customer terms only; rendering never creates an acceptance or customer account. */
export default async function TermsPage() {
  const result = await readPublishedLegal();
  return (
    <PublicPageShell
      current="/terms"
      eyebrow="Customer legal documents"
      title="Customer terms"
      description="Current approved document availability, separate from account acceptance and staff policy."
    >
      <LandingSection
        id="terms-publication"
        eyebrow="Published document"
        title="Current customer terms"
        description="No contractual wording, effective date or version is fabricated when the published projection is unavailable."
      >
        <PublishedLegal result={result} kind="terms" />
        <p className="public-actions">
          There is no acceptance checkbox or optional consent control here. Approved eligibility and
          customer-policy references remain separate onboarding prerequisites. Published immutable
          version history is available through its separately reviewed read-only workflow.
        </p>
        <div className="button-row public-actions">
          <a className="button button-outline" href="/privacy">
            Customer privacy notice
          </a>
          <a className="text-link" href="/account">
            Account setup status
          </a>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
