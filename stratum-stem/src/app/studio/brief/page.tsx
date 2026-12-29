import { runtimeEnvironment } from "@/lib/runtime-environment";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { InquiryForm } from "@/components/inquiry-form";
import { inquiryPresentation } from "@/lib/inquiry-configuration";

export const metadata: Metadata = { title: "Project brief" };
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Account-free bounded project request using existing inquiry storage; no project acceptance or uploads. */
export default async function ProjectBriefPage() {
  const access = inquiryPresentation(await headers(), runtimeEnvironment(), "/studio/brief");
  return (
    <PublicPageShell
      current="/studio/brief"
      eyebrow="From question to scope"
      title="Tell us about your project"
      description="Describe your goal, constraints and preferences, then review the exact brief before sending. Requests use the existing private inquiry workflow; work starts only after scope and terms are agreed separately."
    >
      <LandingSection
        id="project-request"
        eyebrow="Account-free brief"
        title="Project request"
        description="No prices, technical feasibility or delivery dates are promised. Do not include credentials, sensitive documents or children’s details."
      >
        <InquiryForm access={access} requestKind="project" />
      </LandingSection>
      <LandingSection
        id="brief-next"
        eyebrow="What happens next"
        title="Request, review, agree"
        description="An acknowledged receipt means the request was stored, not that the project was accepted."
        tone="soft"
      >
        <ol className="public-list">
          <li>Staff review your goal and practical constraints.</li>
          <li>Reply-address confirmation may be requested before further correspondence.</li>
          <li>Scope, responsibility, fees and timing must be agreed before work begins.</li>
        </ol>
        <div className="button-row public-actions">
          <a className="button button-outline" href="/studio">
            Explore Engineering Studio
          </a>
          <a className="text-link" href="/contact">
            Ask a shorter question
          </a>
          <a className="text-link" href="/workshop-visit">
            Request an accompanied visit
          </a>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
