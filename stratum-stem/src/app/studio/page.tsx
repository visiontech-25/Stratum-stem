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
import { buildPageMetadata } from "@/lib/seo";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata: Metadata = buildPageMetadata({
  title: "Engineering Studio — Custom PCB, Firmware & IoT",
  description:
    "Partner with Stratum Stem Engineering Studio for custom PCB design, ESP32 & STM32 firmware, secure MQTT IoT telemetry, PLC automation, and full handover documentation.",
  path: "/studio",
  keywords: [
    "PCB layout services",
    "STM32 firmware development",
    "ESP32 IoT prototyping",
    "industrial automation studio",
  ],
});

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
      eyebrow="Engineering Studio"
      title="From brief to tested hardware."
      description="Custom PCBs, embedded firmware, secure IoT telemetry, and industrial automation—scoped clearly and handed over with full technical documentation."
      introduction={
        <PublishedPageIntroduction
          result={copy}
          sectionKey="studio.intro"
          fallback={
            <>
              <h1>From brief to tested hardware.</h1>
              <p className="public-page-description">
                Custom PCBs, embedded firmware, secure IoT telemetry, and industrial
                automation—scoped clearly and handed over with full technical documentation.
              </p>
            </>
          }
        />
      }
    >
      <LandingSection
        id="studio-areas"
        eyebrow="Capabilities"
        title="What we engineer"
        description="End-to-end hardware, firmware, and connected-system delivery."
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
        eyebrow="Process"
        title="Four clear stages"
        description="Transparent milestones from initial question to working demonstration."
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
        id="studio-services"
        eyebrow="Services"
        title="Published Studio services"
        description="Current service catalogue entries published by our team."
      >
        <PublishedContentCatalogue result={studioServices} portal="services" />
      </LandingSection>
      <LandingSection
        id="studio-portfolio"
        eyebrow="Case studies"
        title="Published work & feedback"
        description="Reviewed public case studies and permissioned client testimonials."
        tone="soft"
      >
        <PublishedContentCatalogue result={portfolio} portal="portfolio" />
        <PublishedTestimonials result={testimonials} audience="studio" />
      </LandingSection>
      <LandingSection
        id="studio-media"
        eyebrow="Media"
        title="Studio photos & videos"
        description="Published clips and workbench photos from the team."
      >
        <PublishedMedia
          result={media}
          imageHosts={publicMediaConfiguration(runtimeEnvironment())?.imageHosts ?? []}
        />
      </LandingSection>
      <LandingSection
        id="studio-next"
        eyebrow="Start a project"
        title="Ready to scope an idea?"
        description="Share your goal, hardware constraints, or timeline—no account needed to reach out."
        tone="soft"
      >
        <PublicationNotice title="Written scope before work starts">
          Deliverables, timelines, and pricing are confirmed in writing after reviewing your brief.
        </PublicationNotice>
        <div className="button-row public-actions">
          <DocumentLink className="button button-primary" href="/studio/brief">
            Discuss a project{" "}
            <span className="btn-arrow" aria-hidden="true">
              ↗
            </span>
          </DocumentLink>
          <DocumentLink className="button button-outline" href="/workshop-visit">
            Request a visit
          </DocumentLink>
          <DocumentLink className="text-link" href="/studio/portfolio">
            Browse portfolio
          </DocumentLink>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
