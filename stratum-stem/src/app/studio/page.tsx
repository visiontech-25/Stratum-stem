import { runtimeEnvironment } from "@/lib/runtime-environment";
import { DocumentLink } from "@/components/document-link";
import type { Metadata } from "next";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection, PublicationNotice } from "@/components/landing-section";
import { howItWorks, studioCapabilities } from "@/lib/landing-content";
import { PublishedMedia } from "@/components/published-media";
import { readPublishedMedia } from "@/lib/public-media-reader";
import { publicMediaConfiguration } from "@/lib/public-media-contract";
import {
  PublishedContentCatalogue,
  PublishedPageIntroduction,
  PublishedTestimonials,
} from "@/components/published-content";
import { readPublishedContent } from "@/lib/public-content-reader";
export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata: Metadata = { title: "Engineering Studio preview" };

export default async function StudioPage() {
  const [media, copy, services, portfolio, testimonials] = await Promise.all([
    readPublishedMedia("studio.media"),
    readPublishedContent("copy"),
    readPublishedContent("services"),
    readPublishedContent("portfolio"),
    readPublishedContent("testimonials"),
  ]);
  const studioServices =
    services.state === "published"
      ? {
          ...services,
          records: services.records.filter(
            (row) => row.fields.portal === "services" && row.fields.details.audience === "studio",
          ),
        }
      : services;
  return (
    <PublicPageShell
      current="/studio"
      eyebrow="From question to prototype"
      title="Engineering Studio"
      description="Explore our intended engineering focus, from electronics and firmware to connected and automated systems. Send a project request when intake is enabled; scope must be agreed before commissioned work begins."
      introduction={
        <PublishedPageIntroduction
          result={copy}
          sectionKey="studio.intro"
          fallback={
            <>
              <h1>Engineering Studio</h1>
              <p className="public-page-description">
                Explore our intended engineering focus, from electronics and firmware to connected
                and automated systems. Send a project request when intake is enabled; scope must be
                agreed before commissioned work begins.
              </p>
            </>
          }
        />
      }
    >
      <LandingSection
        id="studio-services"
        eyebrow="Published services"
        title="Studio services"
        description="Availability and project scope require separate agreement."
      >
        <PublishedContentCatalogue result={studioServices} portal="services" />
      </LandingSection>
      <LandingSection
        id="studio-portfolio"
        eyebrow="Reviewed evidence"
        title="Published case studies"
        description="Approved public claims only; private client evidence stays private."
      >
        <PublishedContentCatalogue result={portfolio} portal="portfolio" />
        <PublishedTestimonials result={testimonials} audience="studio" />
      </LandingSection>
      <LandingSection
        id="studio-areas"
        eyebrow="Our intended focus"
        title="Technical areas"
        description="These are descriptive areas, not published service records or proof of delivered projects."
      >
        <ul className="tile-grid tile-grid-3">
          {studioCapabilities.map((area) => (
            <li className="tile" key={area.title}>
              <h3>{area.title}</h3>
              <p>{area.text}</p>
            </li>
          ))}
        </ul>
      </LandingSection>
      <LandingSection
        id="studio-process"
        eyebrow="Planned approach"
        title="Clear stages, agreed scope"
        description="This describes the intended process once an approved project inquiry and service workflow is available."
        tone="soft"
      >
        <ol className="tile-grid tile-grid-4">
          {howItWorks.map((step) => (
            <li className="tile" key={step.step}>
              <p className="eyebrow">Step {step.step}</p>
              <h3>{step.title}</h3>
              <p>{step.text}</p>
            </li>
          ))}
        </ol>
      </LandingSection>
      <LandingSection
        id="studio-media"
        eyebrow="Approved media"
        title="Studio media"
        description="Only records approved and published to this exact destination appear here."
      >
        <PublishedMedia
          result={media}
          imageHosts={publicMediaConfiguration(runtimeEnvironment())?.imageHosts ?? []}
        />
      </LandingSection>
      <LandingSection
        id="studio-next"
        eyebrow="Explore further"
        title="Evidence and requests"
        description="Use a short inquiry, project brief or accompanied-visit request when intake is enabled. No project scope or visit is confirmed merely by sending a request."
      >
        <PublicationNotice title="Agree scope before work">
          Service scope, demonstrated evidence and applicable terms must be agreed before work
          begins. Descriptive technical areas do not establish industrial deployment or security
          assurance.
        </PublicationNotice>
        <div className="button-row public-actions">
          <DocumentLink className="button button-outline" href="/contact#contact-inquiry">
            Ask a Studio question
          </DocumentLink>
          <DocumentLink className="text-link" href="/studio/portfolio">
            Portfolio availability
          </DocumentLink>
          <DocumentLink className="text-link" href="/studio/brief">
            Discuss a project
          </DocumentLink>
          <DocumentLink className="text-link" href="/workshop-visit">
            Request an accompanied visit
          </DocumentLink>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
