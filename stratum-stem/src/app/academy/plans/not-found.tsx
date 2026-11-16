import { DocumentLink } from "@/components/document-link";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";

/** Missing, malformed or no-longer-published plan; no historical/private fallback. */
export default function PlanNotFound() {
  return (
    <PublicPageShell
      current="/academy/plans"
      eyebrow="Current publication required"
      title="Plan not found"
      description="This link does not identify a currently published plan. It may have been withdrawn; existing agreements are not changed by this page."
    >
      <LandingSection
        id="plan-not-found"
        eyebrow="Choose from current information"
        title="Return to published plans"
        description="Do not infer a current price, entitlement or booking from an old link."
      >
        <div className="button-row">
          <DocumentLink className="button button-outline" href="/academy/plans">
            Browse published plans
          </DocumentLink>
          <DocumentLink className="text-link" href="/academy/book">
            Ask about a session
          </DocumentLink>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
