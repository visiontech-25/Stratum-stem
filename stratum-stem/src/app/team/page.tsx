import { runtimeEnvironment } from "@/lib/runtime-environment";
import { DocumentLink } from "@/components/document-link";
import type { Metadata } from "next";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { PublishedTeam, PublishedTeamSkills } from "@/components/published-team";
import { readPublishedTeam } from "@/lib/public-team-reader";
import { publicTeamConfiguration } from "@/lib/public-team-contract";
import { buildPageMetadata } from "@/lib/seo";

export const metadata: Metadata = buildPageMetadata({
  title: "Team — Engineers & STEM Educators",
  description:
    "Meet the multidisciplinary Stratum Stem team covering embedded systems, PCB layout, industrial automation, software engineering, and hands-on STEM education.",
  path: "/team",
  keywords: ["Stratum Stem team", "embedded systems engineers", "STEM educators"],
});
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Reads the published-only team projection; rendering never approves profiles or grants access. */
export default async function TeamPage() {
  const team = await readPublishedTeam();
  const config = publicTeamConfiguration(runtimeEnvironment());
  return (
    <PublicPageShell
      current="/team"
      eyebrow="Our team"
      title="People behind the builds."
      description="Opted-in public profiles and technical skills across embedded systems, PCB design, automation, software, and STEM education."
    >
      <LandingSection
        id="team-publication"
        eyebrow="Profiles"
        title="Published team members"
        description="Profiles appear only after each member opts in and approves publication."
      >
        <PublishedTeam
          result={team}
          imageHosts={config?.imageHosts ?? []}
          linkHosts={config?.linkHosts ?? []}
        />
      </LandingSection>
      <LandingSection
        id="team-areas"
        eyebrow="Expertise"
        title="Published skills"
        description="Technical capabilities drawn directly from active published team profiles."
        tone="soft"
      >
        <PublishedTeamSkills result={team} />
        <div className="button-row public-actions">
          <DocumentLink className="button button-primary" href="/services">
            Explore services{" "}
            <span className="btn-arrow" aria-hidden="true">
              ↗
            </span>
          </DocumentLink>
          <DocumentLink className="text-link" href="/contact">
            Contact us
          </DocumentLink>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
