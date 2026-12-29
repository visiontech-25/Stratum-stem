import { runtimeEnvironment } from "@/lib/runtime-environment";
import { DocumentLink } from "@/components/document-link";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { InquiryForm } from "@/components/inquiry-form";
import { inquiryPresentation } from "@/lib/inquiry-configuration";
import {
  academyPlanSelection,
  inquiryPlanReference,
  type InquiryPlanReference,
} from "@/lib/inquiry-request";
import { readPublishedPlans } from "@/lib/public-plan-reader";
import { PublishedBookingLink } from "@/components/published-content";
import { readPublishedContent } from "@/lib/public-content-reader";

export const metadata: Metadata = { title: "Request an Academy session" };
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Session preference request, not a capacity reservation, confirmed booking, payment or enrollment.
 * @param searchParams Optional exact public plan ID/viewed version; no arbitrary prefills or private lookup.
 * @remarks Invalid, withdrawn, changed or unavailable selected plans block that request path rather than
 * silently replacing its scope/price. Visitors may deliberately open a new general request instead.
 */
export default async function AcademyBookPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  let selectedPlan: InquiryPlanReference | null = null,
    selectionNotice: string | null = null,
    currentPlanId: string | null = null;
  if (Object.keys(query).length !== 0) {
    const selection = academyPlanSelection.safeParse(query);
    if (!selection.success)
      selectionNotice =
        "This plan discussion link is invalid. No plan was read or request prepared. Choose a published plan or open a new general session request.";
    else {
      const result = await readPublishedPlans();
      if (result.state !== "published")
        selectionNotice =
          "The selected plan cannot be checked because public plan reading is disabled or unavailable. No plan request is prepared; this does not prove withdrawal.";
      else {
        const plan = result.plans.find((item) => item.publicId === selection.data.plan);
        if (!plan)
          selectionNotice =
            "This plan is no longer in the current published feed. Its old link does not preserve a price or scope; no plan request is prepared.";
        else if (plan.version !== selection.data.version) {
          currentPlanId = plan.publicId;
          selectionNotice =
            "This plan changed after the version in your link. No updated price or scope was silently substituted. Read the current details before starting a new discussion.";
        } else
          selectedPlan = inquiryPlanReference.parse({
            publicId: plan.publicId,
            version: plan.version,
            name: plan.fields.name,
            amountMinor: plan.fields.amountMinor,
            termsVersion: plan.fields.termsVersion,
          });
      }
    }
  }
  const access = inquiryPresentation(await headers(), runtimeEnvironment(), "/academy/book");
  const links = await readPublishedContent("links");
  return (
    <PublicPageShell
      current="/academy/book"
      eyebrow="Learn by building"
      title="Request an Academy session"
      description="Tell us the learning topic and your preferred timing. Send a request to the team, who will reply to agree suitability, fees and an available time. No external scheduling account is required."
    >
      <LandingSection
        id="academy-request"
        eyebrow="Account-free request"
        title="Session preferences"
        description="Dates and group size are preferences, not published capacity. Do not include children’s names, ages, identity documents or other sensitive details."
      >
        {selectionNotice ? (
          <>
            <p role="status">{selectionNotice}</p>
            <div className="button-row public-actions">
              {currentPlanId && (
                <DocumentLink
                  className="button button-outline"
                  href={`/academy/plans/${currentPlanId}`}
                >
                  Read current plan details
                </DocumentLink>
              )}
              <DocumentLink className="text-link" href="/academy/plans">
                Choose a published plan
              </DocumentLink>
              <DocumentLink className="text-link" href="/academy/book">
                Start a general session request without a plan
              </DocumentLink>
            </div>
          </>
        ) : (
          <InquiryForm access={access} requestKind="academy" selectedPlan={selectedPlan} />
        )}
      </LandingSection>
      {!selectionNotice && !selectedPlan && (
        <PublishedBookingLink result={links} purpose="academy-book" />
      )}
      <LandingSection
        id="booking-next"
        eyebrow="Before confirmation"
        title="Agree the details"
        description="An inquiry receipt does not enroll anyone, accept terms or reserve a place."
        tone="soft"
      >
        <ul className="public-list">
          <li>Staff must agree the learning scope, suitability, mode and available time.</li>
          <li>Hardware requirements, fees and applicable terms are discussed separately.</li>
          <li>Guardian, accompaniment and safeguarding arrangements require separate review.</li>
          <li>No external scheduling provider, payment or automatic enrollment is triggered.</li>
        </ul>
        <div className="button-row public-actions">
          <DocumentLink className="button button-outline" href="/academy">
            Explore Academy
          </DocumentLink>
          <DocumentLink className="text-link" href="/academy/classes">
            Class catalogue
          </DocumentLink>
          <DocumentLink className="text-link" href="/academy/plans">
            Published plans
          </DocumentLink>
          <DocumentLink className="text-link" href="/contact">
            Ask a question
          </DocumentLink>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
