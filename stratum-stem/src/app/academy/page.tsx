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
export const dynamic = "force-dynamic";
export const revalidate = 0;

export const metadata: Metadata = { title: "Academy preview" };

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
      eyebrow="Learn by building"
      title="Academy"
      description="Explore our planned hands-on STEM learning direction. Request a session when intake is enabled; actual timing, suitability and enrollment require separate confirmation."
      introduction={
        <PublishedPageIntroduction
          result={copy}
          sectionKey="academy.intro"
          fallback={
            <>
              <h1>Academy</h1>
              <p className="public-page-description">
                Explore our planned hands-on STEM learning direction. Request a session when intake
                is enabled; actual timing, suitability and enrollment require separate confirmation.
              </p>
            </>
          }
        />
      }
    >
      <LandingSection
        id="academy-catalogue"
        eyebrow="Published courses"
        title="Explore the class catalogue"
        description="Reviewed course descriptions do not reserve places or confirm schedules."
      >
        <PublishedContentCatalogue result={courses} portal="courses" />
      </LandingSection>
      <LandingSection
        id="academy-testimonials"
        eyebrow="Permissioned feedback"
        title="Reviewed testimonials"
        description="Only explicitly published testimonials, never private inquiry or student records."
      >
        <PublishedTestimonials result={testimonials} audience="academy" />
      </LandingSection>
      <LandingSection
        id="academy-areas"
        eyebrow="Planned learning areas"
        title="Electronics and code, together"
        description="These areas describe our direction; they are not bookable courses."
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
        eyebrow="Before choosing a class"
        title="What each course must explain"
        description="Every future published course needs its own reviewed information rather than assumptions about age, ability or equipment."
        tone="soft"
      >
        <ul className="public-list">
          {courseDisclosure.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <div className="public-actions">
          <PublicationNotice title={kitPolicy.title}>
            {kitPolicy.body} This is the intended policy, not a kit purchase or sourcing offer. A
            future course must specify its actual requirements.
          </PublicationNotice>
        </div>
      </LandingSection>
      <LandingSection
        id="academy-media"
        eyebrow="Approved media"
        title="Academy media"
        description="Published learning media is separate from courses, enrollment and child-photo consent."
      >
        <PublishedMedia
          result={media}
          imageHosts={publicMediaConfiguration(runtimeEnvironment())?.imageHosts ?? []}
        />
      </LandingSection>
      <LandingSection
        id="academy-plans"
        eyebrow="Reviewed pricing"
        title="Academy subscription plans"
        description="Published plan prices and scope are separate from enrollment, payments and existing agreements."
      >
        <PublishedPlans result={plans} />
        <p>
          <DocumentLink className="text-link" href="/academy/plans">
            Browse published plan details
          </DocumentLink>
        </p>
      </LandingSection>
      <LandingSection
        id="academy-faq"
        eyebrow="Approved answers"
        title="Academy questions"
        description="Published Academy answers only. Private inquiries are never automatically published."
      >
        <PublishedFaqs result={faqs} destination="academy.faq" />
      </LandingSection>
      <LandingSection
        id="academy-next"
        eyebrow="Explore further"
        title="Classes and session requests"
        description="Request a session through the existing inquiry workflow when enabled. Published plan display does not reserve a place or enroll anyone."
      >
        <div className="button-row">
          <DocumentLink className="button button-outline" href="/academy/classes">
            Class catalogue availability
          </DocumentLink>
          <DocumentLink className="text-link" href="/academy/book">
            Request an Academy session
          </DocumentLink>
          <DocumentLink className="text-link" href="/contact#contact-inquiry">
            Ask an Academy question
          </DocumentLink>
        </div>
      </LandingSection>
    </PublicPageShell>
  );
}
