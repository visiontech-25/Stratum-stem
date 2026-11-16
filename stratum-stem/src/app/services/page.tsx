import type { Metadata } from "next";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { PublishedContentCatalogue } from "@/components/published-content";
import { readPublishedContent } from "@/lib/public-content-reader";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata: Metadata = { title: "Published services" };
/** Current reviewed service catalogue only. Browsing neither accepts scope nor confirms availability. */
export default async function ServicesPage() {
  const result = await readPublishedContent("services");
  return (
    <PublicPageShell
      current="/services"
      eyebrow="Build or learn"
      title="Published services"
      description="Reviewed service explanations and outcomes. Discuss scope, actual availability and applicable terms before work begins."
    >
      <LandingSection
        id="service-availability"
        eyebrow="Published catalogue"
        title="Service explanations"
        description="Only intentionally published records appear; drafts and private review evidence stay private."
      >
        <PublishedContentCatalogue result={result} portal="services" />
        <div className="button-row public-actions">
          <a className="button button-outline" href="/studio/brief">
            Discuss a project
          </a>
          <a className="text-link" href="/workshop-visit">
            Request an accompanied visit
          </a>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
