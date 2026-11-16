import { DocumentLink } from "@/components/document-link";
import type { Metadata } from "next";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { PublishedPlans } from "@/components/published-plans";
import { readPublishedPlans } from "@/lib/public-plan-reader";

export const metadata: Metadata = { title: "Academy plans" };
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Account-free current-plan browsing through the existing bounded published projection.
 * Unavailable, disabled and genuinely empty feeds remain distinct; no checkout or private lookup.
 */
export default async function AcademyPlansPage() {
  const result = await readPublishedPlans();
  return (
    <PublicPageShell
      current="/academy/plans"
      eyebrow="Understand the scope"
      title="Academy plans"
      description="Browse currently published plan prices, inclusions, exclusions and terms. A plan is not a course schedule or a reserved place."
    >
      <LandingSection
        id="published-plans"
        eyebrow="Current published information"
        title="Plan scope and prices"
        description="Read the actual published disclosures before discussing a session. Existing agreements retain their own snapshots."
      >
        <PublishedPlans result={result} />
        <div className="button-row public-actions">
          <DocumentLink className="button button-outline" href="/academy/book">
            Request an Academy session
          </DocumentLink>
          <DocumentLink className="text-link" href="/academy/classes">
            Class catalogue availability
          </DocumentLink>
          <DocumentLink className="text-link" href="/academy">
            Back to Academy
          </DocumentLink>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
