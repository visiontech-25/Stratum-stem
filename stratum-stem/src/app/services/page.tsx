import type { Metadata } from "next";
import Link from "next/link";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { PublishedContentCatalogue } from "@/components/published-content";
import { readPublishedContent } from "@/lib/public-content-reader";
import { buildPageMetadata } from "@/lib/seo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata: Metadata = buildPageMetadata({
  title: "Services — Hardware Engineering & STEM Training",
  description:
    "Explore Stratum Stem services spanning custom electronics, embedded firmware, IoT telemetry, industrial automation, and hands-on STEM academy cohorts.",
  path: "/services",
  keywords: ["hardware engineering services", "IoT consulting", "STEM training programs"],
});

/** Published services catalogue overview. */
export default async function ServicesPage() {
  const result = await readPublishedContent("services");
  return (
    <PublicPageShell
      current="/services"
      eyebrow="Services"
      title="Engineering & STEM services."
      description="Explore published offerings across our Engineering Studio and Academy, then start a brief or visit request."
    >
      <LandingSection
        id="service-availability"
        eyebrow="Catalogue"
        title="Published services"
        description="Scope, schedule, and pricing are confirmed in writing before work begins."
      >
        <PublishedContentCatalogue result={result} portal="services" />
        <div className="button-row public-actions">
          <Link className="button button-primary" href="/studio/brief" prefetch={false}>
            Discuss a project{" "}
            <span className="btn-arrow" aria-hidden="true">
              ↗
            </span>
          </Link>
          <Link className="button button-outline" href="/academy/classes" prefetch={false}>
            Browse Academy classes
          </Link>
          <Link className="text-link" href="/workshop-visit" prefetch={false}>
            Request a workshop visit
          </Link>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
