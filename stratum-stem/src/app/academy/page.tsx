import { runtimeEnvironment } from "@/lib/runtime-environment";
import { DocumentLink } from "@/components/document-link";
import { PublishedFaqs } from "@/components/published-faqs";
import { readPublishedFaqs } from "@/lib/public-faq-reader";
import type { Metadata } from "next";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection, PublicationNotice } from "@/components/landing-section";
import { academyAreas, courseDisclosure, kitPolicy } from "@/lib/landing-content";
import { PublishedMedia } from "@/components/published-media";
import { readPublishedMedia } from "@/lib/public-media-reader";
import { publicMediaConfiguration } from "@/lib/public-media-contract";
import { PublishedPlans } from "@/components/published-plans";
import { readPublishedPlans } from "@/lib/public-plan-reader";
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
  title: "STEM Academy — Electronics, Coding & Robotics Courses",
  description:
    "Learn electronics, ESP32 & Arduino coding, robotics, and connected IoT systems on real hardware with Stratum Stem Academy workshops for learners, schools, and universities.",
  path: "/academy",
  keywords: [
    "STEM classes",
    "robotics workshops",
    "Arduino and ESP32 courses",
    "school STEM program",
  ],
});

export default async function AcademyPage() {
  const [media, plans, faqs, copy, courses, testimonials] = await Promise.all([
    readPublishedMedia("academy.media"),
    readPublishedPlans(),
    readPublishedFaqs("academy.faq"),
    readPublishedContent("copy"),
    readPublishedContent("courses"),
    readPublishedContent("testimonials"),
  ]);
  return (
    <PublicPageShell
      current="/academy"
      eyebrow="Academy"
      title="Hands-on STEM, taught on real hardware."
      description="Practical courses and workshops in electronics, embedded coding, connected devices, and automation—for learners, schools, and universities."
      introduction={
        <PublishedPageIntroduction
          result={copy}
          sectionKey="academy.intro"
          fallback={
            <>
              <h1>Hands-on STEM, taught on real hardware.</h1>
              <p className="public-page-description">
                Practical courses and workshops in electronics, embedded coding, connected devices,
                and automation—for learners, schools, and universities.
              </p>
            </>
          }
        />
      }
    >
      <LandingSection
        id="academy-areas"
        eyebrow="Tracks"
        title="Electronics and code, together"
        description="Four core learning tracks built around real microcontrollers, sensors, and circuits."
      >
        <ul className="tile-grid tile-grid-4">
          {academyAreas.map((area) => (
            <li className="tile" key={area.title}>
              <h3>{area.title}</h3>
              <p>{area.text}</p>
            </li>
          ))}
        </ul>
      </LandingSection>
      <LandingSection
        id="academy-disclosures"
        eyebrow="Course transparency"
        title="What every course shows"
        description="Clear expectations before you sign up or book a cohort."
        tone="soft"
      >
        <ul className="public-list">
          {courseDisclosure.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <div className="public-actions">
          <PublicationNotice title={kitPolicy.title}>{kitPolicy.body}</PublicationNotice>
        </div>
      </LandingSection>
      <LandingSection
        id="academy-catalogue"
        eyebrow="Catalogue"
        title="Published classes"
        description="Browse published courses and request a session or cohort."
      >
        <PublishedContentCatalogue result={courses} portal="courses" />
        <div className="button-row public-actions">
          <DocumentLink className="button button-primary" href="/academy/classes">
            Browse class catalogue{" "}
            <span className="btn-arrow" aria-hidden="true">
              ↗
            </span>
          </DocumentLink>
          <DocumentLink className="button button-outline" href="/academy/book">
            Request a session
          </DocumentLink>
        </div>
      </LandingSection>
      <LandingSection
        id="academy-plans"
        eyebrow="Pricing"
        title="Academy plans"
        description="Published plans separate tuition from optional hardware kits."
        tone="soft"
      >
        <PublishedPlans result={plans} />
        <DocumentLink className="text-link" href="/academy/plans">
          View plan details{" "}
          <span className="btn-arrow" aria-hidden="true">
            ↗
          </span>
        </DocumentLink>
      </LandingSection>
      <LandingSection
        id="academy-testimonials"
        eyebrow="Feedback"
        title="Learner & partner testimonials"
        description="Permissioned public feedback from our community."
      >
        <PublishedTestimonials result={testimonials} audience="academy" />
      </LandingSection>
      <LandingSection
        id="academy-media"
        eyebrow="Media"
        title="Academy in action"
        description="Published photos and clips from workshops and labs."
        tone="soft"
      >
        <PublishedMedia
          result={media}
          imageHosts={publicMediaConfiguration(runtimeEnvironment())?.imageHosts ?? []}
        />
      </LandingSection>
      <LandingSection
        id="academy-faq"
        eyebrow="FAQ"
        title="Academy questions"
        description="Answers about sessions, age guidance, and kits."
      >
        <PublishedFaqs result={faqs} destination="academy.faq" />
      </LandingSection>
    </PublicPageShell>
  );
}
