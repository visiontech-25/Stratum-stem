import type { Metadata } from "next";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { PublishedSimulationCatalogue } from "@/components/published-content";
import { readPublishedContent } from "@/lib/public-content-reader";
import { LiveProjects, type PublicLiveProject } from "@/components/live-projects";
import { buildPageMetadata } from "@/lib/seo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata: Metadata = buildPageMetadata({
  title: "Live IoT Demos & Circuit Simulations",
  description:
    "Explore verified live IoT telemetry dashboards, Wokwi circuit simulations, and supervised workshop demonstrations from Stratum Stem.",
  path: "/demo",
  keywords: ["live IoT demo", "Wokwi circuit simulations", "hardware demonstration"],
});

/** Account-free demonstrations page using published catalogue feeds and multiple admin-managed project dashboards.
 * @returns Read-only published widgets, bounded simulation links or explicit empty/unavailable states and demonstration requests.
 * No provider connection, browser identity read or live hardware command is made by opening the page.
 */
export default async function DemoPage() {
  const [services, courses, portfolio] = await Promise.all([
    readPublishedContent("services"),
    readPublishedContent("courses"),
    readPublishedContent("portfolio"),
  ]);
  const projects: PublicLiveProject[] =
    portfolio.state === "published"
      ? portfolio.records.flatMap((record) => {
          const fields = record.fields;
          return fields.portal === "portfolio" && fields.details.dashboard
            ? [
                {
                  slug: fields.slug,
                  version: record.version,
                  title: fields.title,
                  summary: fields.summary,
                  limitations: fields.details.limitations,
                  dashboard: fields.details.dashboard,
                },
              ]
            : [];
        })
      : [];
  return (
    <PublicPageShell
      current="/demo"
      eyebrow="See it working"
      title="Simulations and demonstrations"
      description="Explore a published simulation or request a supervised demonstration. Each option explains what it can show and what remains to be checked on real hardware."
    >
      <LandingSection
        id="live"
        eyebrow="Live projects"
        title="Verified project dashboards"
        description="Choose a published project to see its verified live measurements. Connection settings and editing stay with our team."
      >
        {portfolio.state === "unavailable" ? (
          <p role="status">The project catalogue could not be loaded. Please try again later.</p>
        ) : (
          <LiveProjects projects={projects} />
        )}
      </LandingSection>
      <LandingSection
        id="service-simulations"
        eyebrow="Services"
        title="Explore a service simulation"
        description="Simulation, not real hardware. Projects open on Wokwi only when you follow their links."
      >
        <PublishedSimulationCatalogue result={services} portal="services" />
      </LandingSection>
      <LandingSection
        id="course-simulations"
        eyebrow="Academy"
        title="Explore a course simulation"
        description="Read the published age, skill and equipment guidance before discussing a course."
      >
        <PublishedSimulationCatalogue result={courses} portal="courses" />
      </LandingSection>
      <LandingSection
        id="portfolio-simulations"
        eyebrow="Studio"
        title="Explore a project simulation"
        description="A model illustrates its stated scope; it does not establish that a physical project was delivered or accepted."
      >
        <PublishedSimulationCatalogue result={portfolio} portal="portfolio" />
      </LandingSection>
      <LandingSection
        id="supervised-demonstrations"
        eyebrow="Together"
        title="See a supervised demonstration"
        description="Agree the timing, purpose and supervision with the team before attending."
      >
        <div className="landing-grid landing-grid-two">
          <article className="public-card">
            <h3>Workshop visit</h3>
            <p>
              Request an accompanied visit. Wait for a confirmed host, location, time and safety
              arrangements before travelling.
            </p>
            <a className="button button-outline" href="/workshop-visit">
              Request a workshop visit
            </a>
          </article>
          <article className="public-card">
            <h3>Live session</h3>
            <p>
              Ask for an online demonstration through the Academy request form. A request does not
              reserve a place or confirm a session.
            </p>
            <a className="button button-outline" href="/academy/book">
              Request a live session
            </a>
          </article>
        </div>
        <p role="note">
          Live hardware controls are unavailable. Simulation links do not operate workshop
          equipment.
        </p>
      </LandingSection>
    </PublicPageShell>
  );
}
