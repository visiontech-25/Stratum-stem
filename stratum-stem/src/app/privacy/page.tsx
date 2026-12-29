import type { Metadata } from "next";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { PublishedLegal } from "@/components/published-legal";
import { readPublishedLegal } from "@/lib/public-legal-reader";
import { buildPageMetadata } from "@/lib/seo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata: Metadata = buildPageMetadata({
  title: "Privacy Notice & Data Rights",
  description:
    "Learn how Stratum Stem protects inquiry and customer data, keeps optional permissions off by default, and handles access, export, or deletion requests.",
  path: "/privacy",
});

/** Current published customer privacy notice; no consent or identity mutation occurs on render. */
export default async function PrivacyPage() {
  const result = await readPublishedLegal();
  return (
    <PublicPageShell
      current="/privacy"
      eyebrow="Legal documents"
      title="Privacy notice"
      description="How we handle customer data, inquiries, and optional permissions."
    >
      <LandingSection
        id="privacy-publication"
        eyebrow="Published document"
        title="Current privacy notice"
        description="Approved notice text is shown here when published. Optional marketing, analytics, and youth media permissions stay separate and off by default."
      >
        <PublishedLegal result={result} kind="privacy" />
        <div className="button-row public-actions">
          <a className="button button-outline" href="/terms">
            Read customer terms
          </a>
          <a className="text-link" href="/account/settings">
            Settings &amp; policies
          </a>
          <a className="text-link" href="/contact">
            Contact us
          </a>
        </div>
      </LandingSection>
      <LandingSection
        id="privacy-requests"
        eyebrow="Your controls"
        title="Permissions & data requests"
        description="Signed-in customers can review permissions, withdraw consent, or submit access, export, and deletion requests from their account page."
        tone="soft"
      >
        <div className="button-row public-actions">
          <a className="button button-primary" href="/account#customer-operations">
            Open account controls
          </a>
          <a className="text-link" href="/contact#contact-inquiry">
            Ask a privacy question
          </a>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
