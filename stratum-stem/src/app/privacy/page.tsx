import type { Metadata } from "next";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { PublishedLegal } from "@/components/published-legal";
import { readPublishedLegal } from "@/lib/public-legal-reader";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata: Metadata = { title: "Customer privacy notice" };

/** Current published customer privacy text only; no consent, acknowledgement or identity mutation. */
export default async function PrivacyPage() {
  const result = await readPublishedLegal();
  return (
    <PublicPageShell
      current="/privacy"
      eyebrow="Customer legal documents"
      title="Customer privacy notice"
      description="Current approved notice availability; reading is not optional consent or a compliance certification."
    >
      <LandingSection
        id="privacy-publication"
        eyebrow="Published document"
        title="Current customer privacy notice"
        description="Actual approved document fields are shown only when the fixed projection is available and valid."
      >
        <PublishedLegal result={result} kind="privacy" />
        <p className="public-actions">
          No marketing, analytics or child-photo permission is collected here. Optional permissions
          remain separate, default off and withdrawable. Reading does not assert that browsing has
          no technical processing or approve external providers. Published immutable version history
          is available through its separately reviewed read-only workflow.
        </p>
        <div className="button-row public-actions">
          <a className="button button-outline" href="/terms">
            Customer terms
          </a>
          <a className="text-link" href="/contact">
            Contact availability
          </a>
        </div>
      </LandingSection>
      <LandingSection
        id="privacy-requests"
        eyebrow="Existing customer workflows"
        title="Review permissions or request help"
        description="Use the owned account controls for recorded optional permissions, support and data-rights requests. This public page does not submit or fulfill them."
        tone="soft"
      >
        <p>
          Read your current owned account explicitly to review consent, withdraw a recorded grant,
          or submit an access, correction, export or deletion request. Native ownership, reviewed
          policy and lawful retention/holds still apply; a request status is not proof of
          fulfillment.
        </p>
        <p>
          If you do not have a usable customer account, use the account-free inquiry for a question
          when enabled. A typed reply address is not verified identity or permission to release
          private records.
        </p>
        <div className="button-row public-actions">
          <a className="button button-outline" href="/account#customer-operations">
            Owned permissions and data-rights controls
          </a>
          <a className="text-link" href="/contact#contact-inquiry">
            Ask an account-free privacy question
          </a>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
