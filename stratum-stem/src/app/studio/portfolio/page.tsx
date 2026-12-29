import { runtimeEnvironment } from "@/lib/runtime-environment";
import { DocumentLink } from "@/components/document-link";
import type { Metadata } from "next";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { PublishedMedia } from "@/components/published-media";
import { readPublishedMedia } from "@/lib/public-media-reader";
import { publicMediaConfiguration } from "@/lib/public-media-contract";
import { PublishedContentCatalogue } from "@/components/published-content";
import { readPublishedContent } from "@/lib/public-content-reader";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata: Metadata = { title: "Portfolio availability" };

export default async function PortfolioPage() {
  const [media, portfolio] = await Promise.all([
    readPublishedMedia("portfolio.media"),
    readPublishedContent("portfolio"),
  ]);
  return (
    <PublicPageShell
      current="/studio/portfolio"
      eyebrow="Evidence before claims"
      title="Portfolio availability"
      description="Approved case studies explain what was built, its limits and the evidence behind the result. Publication does not establish current availability or a general performance guarantee."
    >
      <LandingSection
        id="portfolio-media"
        eyebrow="Approved media"
        title="Portfolio media"
        description="Reviewed media does not by itself establish a customer case study or performance claim."
      >
        <PublishedMedia
          result={media}
          imageHosts={publicMediaConfiguration(runtimeEnvironment())?.imageHosts ?? []}
        />
      </LandingSection>
      <LandingSection
        id="portfolio-availability"
        eyebrow="Reviewed publication"
        title="Published case studies"
        description="Planned capabilities are not evidence of completed customer work."
      >
        <PublishedContentCatalogue result={portfolio} portal="portfolio" />
        <div className="button-row public-actions">
          <DocumentLink className="button button-outline" href="/studio">
            Explore the Studio direction
          </DocumentLink>
          <DocumentLink className="text-link" href="/studio/brief">
            Discuss a project
          </DocumentLink>
          <DocumentLink className="text-link" href="/#demo">
            Home demonstration availability
          </DocumentLink>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
