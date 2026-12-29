import { runtimeEnvironment } from "@/lib/runtime-environment";
import { DocumentLink } from "@/components/document-link";
import type { Metadata } from "next";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { PublishedTeam, PublishedTeamSkills } from "@/components/published-team";
import { readPublishedTeam } from "@/lib/public-team-reader";
import { publicTeamConfiguration } from "@/lib/public-team-contract";

export const metadata: Metadata = { title: "Team public profiles" };
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Reads the published-only team projection; page rendering cannot approve profiles or grant access. */
export default async function TeamPage() {
  const team = await readPublishedTeam();
  const config = publicTeamConfiguration(runtimeEnvironment());
  return (
    <PublicPageShell
      current="/team"
      eyebrow="People behind the direction"
      title="Team public profiles"
      description="The initial team has seven cofounders. Names, portraits, biographies and professional links are not published here without each person’s opted-in, reviewed public profile."
    >
      <LandingSection
        id="team-publication"
        eyebrow="Opt-in publication"
        title="Reviewed public profiles"
        description="Team size does not establish identities, individual qualifications or platform permissions."
      >
        <PublishedTeam
          result={team}
          imageHosts={config?.imageHosts ?? []}
          linkHosts={config?.linkHosts ?? []}
        />
      </LandingSection>
      <LandingSection
        id="team-areas"
        eyebrow="Opted-in profile skills"
        title="Reviewed public skills"
        description="Only skills in current active published profiles appear here; no sample capabilities or inferred qualifications."
        tone="soft"
      >
        <PublishedTeamSkills result={team} />
        <div className="button-row public-actions">
          <DocumentLink className="button button-outline" href="/services">
            Explore the planned pathways
          </DocumentLink>
          <DocumentLink className="text-link" href="/contact">
            Contact availability
          </DocumentLink>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
