import { runtimeEnvironment } from "@/lib/runtime-environment";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { InquiryForm } from "@/components/inquiry-form";
import { inquiryPresentation } from "@/lib/inquiry-configuration";
import { PublishedBookingLink } from "@/components/published-content";
import { readPublishedContent } from "@/lib/public-content-reader";

export const metadata: Metadata = { title: "Request a workshop visit" };
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Accompanied-visit preference request using existing inquiries; never grants location access or attendance. */
export default async function WorkshopVisitPage() {
  const access = inquiryPresentation(await headers(), runtimeEnvironment(), "/workshop-visit");
  const links = await readPublishedContent("links");
  return (
    <PublicPageShell
      current="/workshop-visit"
      eyebrow="See the work safely"
      title="Request an accompanied workshop visit"
      description="Tell us what you would like to see and your preferred time. The team will reply to agree a host, location, timing and safety arrangements. No external scheduling account is required."
    >
      <LandingSection
        id="workshop-request"
        eyebrow="Account-free request"
        title="Visit preferences"
        description="Do not travel until the visit is explicitly confirmed. A public contact location is not an invitation to attend, and the form grants no workshop access."
      >
        <InquiryForm access={access} requestKind="workshop" />
      </LandingSection>
      <PublishedBookingLink result={links} purpose="workshop-book" />
      <LandingSection
        id="visit-next"
        eyebrow="Before attending"
        title="Confirmation and accompaniment"
        description="A stored request is not a scheduled visit or permission for unattended access."
        tone="soft"
      >
        <ul className="public-list">
          <li>Staff must confirm the host, reviewed location, date and group arrangements.</li>
          <li>Applicable safety, guardian and accompaniment requirements must be agreed.</li>
          <li>
            Do not include children’s personal details or sensitive access needs in free text.
          </li>
        </ul>
        <div className="button-row public-actions">
          <a className="button button-outline" href="/studio">
            Explore Engineering Studio
          </a>
          <a className="text-link" href="/academy">
            Explore Academy
          </a>
          <a className="text-link" href="/contact">
            Ask a question
          </a>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
