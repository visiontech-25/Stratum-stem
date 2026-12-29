import { runtimeEnvironment } from "@/lib/runtime-environment";
import { DocumentLink } from "@/components/document-link";
import { PublishedFaqs } from "@/components/published-faqs";
import { readPublishedFaqs } from "@/lib/public-faq-reader";
import { headers } from "next/headers";
import { InquiryForm } from "@/components/inquiry-form";
import { inquiryPresentation } from "@/lib/inquiry-configuration";
import { Brand } from "@/components/brand";
import { AccountDocumentLink } from "@/components/account-document-link";
import { PublishedMedia } from "@/components/published-media";
import { readPublishedMedia } from "@/lib/public-media-reader";
import { publicMediaConfiguration } from "@/lib/public-media-contract";
import { PublishedTeam, PublishedTeamSkills } from "@/components/published-team";
import { readPublishedTeam } from "@/lib/public-team-reader";
import { publicTeamConfiguration } from "@/lib/public-team-contract";
import { PublishedPlans } from "@/components/published-plans";
import { readPublishedPlans } from "@/lib/public-plan-reader";
import { Icon } from "@/components/landing-icons";
import { readPublishedContactSettings } from "@/lib/public-contact-settings-reader";
import { presentedContact } from "@/lib/public-contact-settings-contract";
import { LandingSection } from "@/components/landing-section";
import {
  PublishedContentCatalogue,
  PublishedOrganisationLinks,
  PublishedPageIntroduction,
  PublishedTestimonials,
} from "@/components/published-content";
import { readPublishedContent } from "@/lib/public-content-reader";
import {
  academyAreas,
  audiences,
  courseDisclosure,
  footerLinks,
  howItWorks,
  kitPolicy,
  learningAreas,
  missionStatement,
  priceDisclosures,
  servicePaths,
  showcaseSlots,
  standards,
  studioCapabilities,
} from "@/lib/landing-content";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type Tile = { readonly icon: string; readonly title: string; readonly text: string };

function TileGrid({
  tiles,
  label,
  columns = 3,
}: {
  tiles: readonly Tile[];
  label: string;
  columns?: 2 | 3 | 4;
}) {
  return (
    <ul className={`tile-grid tile-grid-${columns}`} aria-label={label}>
      {tiles.map((tile) => (
        <li className="tile" key={tile.title}>
          <span className="tile-icon">
            <Icon name={tile.icon} />
          </span>
          <h4>{tile.title}</h4>
          <p>{tile.text}</p>
        </li>
      ))}
    </ul>
  );
}

/** Renders published landing content, reserving showcase frames while media is absent or unavailable. */
export default async function HomePage() {
  const inquiryAccess = inquiryPresentation(await headers(), runtimeEnvironment(), "/");
  const [
    media,
    team,
    plans,
    faqs,
    contactPublication,
    copy,
    services,
    courses,
    portfolio,
    testimonials,
    links,
  ] = await Promise.all([
    readPublishedMedia("home.showcase"),
    readPublishedTeam(),
    readPublishedPlans(),
    readPublishedFaqs("home.faq"),
    readPublishedContactSettings(),
    readPublishedContent("copy"),
    readPublishedContent("services"),
    readPublishedContent("courses"),
    readPublishedContent("portfolio"),
    readPublishedContent("testimonials"),
    readPublishedContent("links"),
  ]);
  const teamConfig = publicTeamConfiguration(runtimeEnvironment());
  const imageHosts = publicMediaConfiguration(runtimeEnvironment())?.imageHosts ?? [];
  const contact = presentedContact(contactPublication);
  const whatsappUrl = contact.whatsappEnabled ? contact.whatsappUrl : null;
  const hasContact = Boolean(whatsappUrl || contact.email || contact.phone || contact.location);
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header landing-header page-gutter" data-landing-section="header">
        <div className="header-inner">
          <DocumentLink href="/" aria-label="Stratum Stem home">
            <Brand />
          </DocumentLink>
          <nav aria-label="Main navigation">
            <DocumentLink href="/services">Services</DocumentLink>
            <DocumentLink href="/academy/classes">Courses</DocumentLink>
            <a href="#demo">Demo</a>
            <DocumentLink href="/contact">Contact</DocumentLink>
            <a className="button button-small button-primary" href="#inquiry">
              Inquiry availability
            </a>
          </nav>
          <div className="landing-account">
            <AccountDocumentLink className="button button-small button-outline" href="/login">
              Login
            </AccountDocumentLink>
            <AccountDocumentLink className="button button-small button-outline" href="/register">
              Sign up
            </AccountDocumentLink>
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <section
          className="hero landing-hero page-gutter"
          aria-labelledby="hero-title"
          data-landing-section="hero"
        >
          <div className="hero-inner">
            <div className="hero-copy">
              <p className="eyebrow">
                <span className="accent-dot" aria-hidden="true" /> Stratum Stem · Local preview
              </p>
              <PublishedPageIntroduction
                result={copy}
                sectionKey="home.hero"
                headingId="hero-title"
                fallback={
                  <>
                    <h1 id="hero-title">
                      <span>Engineering ideas.</span> <span>Empowering minds.</span>{" "}
                      <em>Building tomorrow.</em>
                    </h1>
                    <p className="hero-description">
                      From electronics, coding and engineering design to prototyping, automation and
                      technical solutions, we bring ideas to life. Through our Engineering Studio
                      and Academy, we provide practical engineering services, innovative solutions
                      and hands-on STEM learning for individuals, students, schools, universities,
                      businesses and organisations. Wherever there is an idea to explore or a
                      problem to solve, we help make it happen.
                    </p>
                  </>
                }
              />
              <div className="hero-context" aria-label="Our planned focus">
                <span>Engineering services & technical solutions</span>
                <span>Hands-on STEM learning</span>
              </div>
              <div className="button-row">
                <DocumentLink className="button button-primary" href="/studio">
                  Engineering Studio <span aria-hidden="true">↗</span>
                </DocumentLink>
                <DocumentLink className="button button-outline" href="/academy">
                  Academy <span aria-hidden="true">↗</span>
                </DocumentLink>
              </div>
              <p className="small-note">
                Explore our direction or send a request when intake is enabled. Requests do not
                confirm work, visits, payments or enrollment.
              </p>
            </div>
            <div
              className="material-panel landing-material"
              aria-label="Our approach: learn, connect and make. Decorative typography, not project evidence."
            >
              <div className="panel-heading">
                <span className="mono">THE STRATUM STEM APPROACH</span>
                <span className="panel-mark" aria-hidden="true">
                  S / S
                </span>
              </div>
              <div className="material-word">
                Learn.
                <br />
                <span>Connect.</span>
                <br />
                Make.
              </div>
              <div className="panel-footer">
                <span>Two paths. A practical mindset.</span>
                <span aria-hidden="true">↗</span>
              </div>
            </div>
          </div>
          <ul className="audience-strip" aria-label="Who we serve">
            {audiences.map((audience) => (
              <li key={audience}>{audience}</li>
            ))}
          </ul>
        </section>

        <LandingSection
          id="services"
          eyebrow="Choose your service"
          title="What would you like to explore?"
          description="An engineering idea to develop, or a new skill to discover? Choose a path below. Request a discussion when intake is enabled; scope, suitability and enrollment are agreed separately."
          tone="soft"
        >
          <div className="mission-band">
            <div className="mission-copy">
              <p className="eyebrow">{missionStatement.eyebrow}</p>
              <h3>{missionStatement.title}</h3>
              <p>{missionStatement.body}</p>
            </div>
            <ul className="mission-pillars" aria-label="What we stand for">
              {missionStatement.pillars.map((pillar) => (
                <li key={pillar.title}>
                  <span className="tile-icon">
                    <Icon name={pillar.icon} />
                  </span>
                  <strong>{pillar.title}</strong>
                  <span>{pillar.text}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="landing-grid landing-grid-two service-path-grid">
            {servicePaths.map((path) => (
              <article
                id={path.id}
                className="focus-card service-path"
                aria-labelledby={`${path.id}-title`}
                key={path.id}
              >
                <p className="eyebrow">{path.eyebrow}</p>
                <h3 id={`${path.id}-title`}>{path.title}</h3>
                <p className="service-audience">{path.audience}</p>
                <p>{path.description}</p>
                <ul className="service-topics" aria-label={`${path.title} planned focus`}>
                  {path.topics.map((topic) => (
                    <li key={topic}>{topic}</li>
                  ))}
                </ul>
                <DocumentLink className="text-link service-link" href={`/${path.id}`}>
                  Explore {path.title} <span aria-hidden="true">↗</span>
                </DocumentLink>
                <p className="card-detail">{path.note}</p>
              </article>
            ))}
          </div>
          <PublishedContentCatalogue result={services} portal="services" />
          <div className="capability-columns">
            <div className="capability-group">
              <h3>How Engineering Studio can help</h3>
              <TileGrid
                tiles={studioCapabilities}
                label="Engineering Studio areas of work"
                columns={3}
              />
            </div>
            <div className="capability-group">
              <h3>What Academy learners explore</h3>
              <TileGrid tiles={academyAreas} label="Academy learning areas" columns={4} />
            </div>
          </div>
          <div className="steps-block">
            <h3>How working with us will go</h3>
            <ol className="steps" aria-label="How working with us will go">
              {howItWorks.map((item) => (
                <li className="step" key={item.step}>
                  <span className="step-number" aria-hidden="true">
                    {item.step}
                  </span>
                  <h4>{item.title}</h4>
                  <p>{item.text}</p>
                </li>
              ))}
            </ol>
            <p className="small-note">
              These areas describe where we work. Availability of each service must be confirmed
              separately from your request.
            </p>
          </div>
        </LandingSection>

        <LandingSection
          id="showcase"
          eyebrow="Showcase"
          title="Real work deserves a closer look."
          description="This space is for approved project and learning media—not stock images presented as our work."
        >
          <PublishedMedia result={media} imageHosts={imageHosts} />
          {(media.state !== "published" || !media.items.length) && (
            <div className="slot-grid" aria-label="Showcase media spaces">
              {showcaseSlots.map((slot) => (
                <article className="media-slot" key={slot.title} aria-label={slot.title}>
                  <div className="slot-frame" aria-hidden="true">
                    <Icon name={slot.icon} />
                  </div>
                  <h3>{slot.title}</h3>
                  <p>{slot.text}</p>
                  <span className="slot-status">
                    {media.state === "unavailable"
                      ? "Media temporarily unavailable"
                      : "Awaiting media from our team"}
                  </span>
                </article>
              ))}
            </div>
          )}
        </LandingSection>

        <LandingSection
          id="courses"
          eyebrow="Courses"
          title="Find your next learning project."
          description="A published course should make the choice clear: who it suits, what you’ll learn, how it runs and what you need to bring."
          tone="soft"
        >
          <h3 className="subhead">Learning areas we are building courses around</h3>
          <TileGrid tiles={learningAreas} label="Planned learning areas" columns={4} />
          <div className="landing-grid landing-grid-two">
            <div className="checklist-card">
              <h3>Every course page will tell you</h3>
              <ul className="checklist">
                {courseDisclosure.map((item) => (
                  <li key={item}>
                    <span className="check-mark" aria-hidden="true">
                      <Icon name="check" />
                    </span>
                    {item}
                  </li>
                ))}
              </ul>
            </div>
            <div className="callout">
              <span className="tile-icon">
                <Icon name="chip" />
              </span>
              <h3>{kitPolicy.title}</h3>
              <p>{kitPolicy.body}</p>
            </div>
          </div>
          <PublishedContentCatalogue result={courses} portal="courses" />
          <p className="landing-note">
            Kit inclusion and age suitability must be stated per course; neither is assumed.
          </p>
          <DocumentLink className="text-link" href="/academy/classes">
            Explore class catalogue availability <span aria-hidden="true">↗</span>
          </DocumentLink>
        </LandingSection>

        <LandingSection
          id="proof"
          eyebrow="Proof, not promises"
          title="Let the evidence do the talking."
          description="Completed work, permissioned testimonials and properly sourced figures belong here once they are reviewed."
        >
          <h3 className="subhead">The standards we hold ourselves to</h3>
          <TileGrid tiles={standards} label="Our working standards" columns={4} />
          <PublishedContentCatalogue result={portfolio} portal="portfolio" />
          <PublishedTestimonials result={testimonials} audience="general" />
          <p className="small-note">
            Decorative artwork is not evidence of completed work, certification or measured
            performance.
          </p>
        </LandingSection>

        <LandingSection
          id="pricing"
          eyebrow="Pricing summary"
          title="Clear scope. Clear costs."
          description="Future published prices need to explain what is included, what is separate and which reviewed terms apply."
          tone="soft"
        >
          <ul className="disclosure-grid" aria-label="What every published price will show">
            {priceDisclosures.map((item) => (
              <li key={item.title}>
                <span className="disclosure-mark" aria-hidden="true" />
                <h4>{item.title}</h4>
                <p>{item.text}</p>
              </li>
            ))}
          </ul>
          <PublishedPlans result={plans} />
          <DocumentLink className="text-link" href="/academy/plans">
            Browse published plan details <span aria-hidden="true">↗</span>
          </DocumentLink>
          <p>
            <a className="text-link" href="#inquiry">
              Ask a pricing question
            </a>
          </p>
        </LandingSection>

        <LandingSection
          id="demo"
          eyebrow="See it working"
          title="A closer look, without the guesswork."
          description="Workshop visits, live sessions and simulations are different experiences. Availability, safety and any simulation limits must be stated plainly."
        >
          <div className="landing-grid landing-grid-three">
            <article className="focus-card">
              <p className="eyebrow">In person</p>
              <h3>Workshop visit</h3>
              <p>
                Request an accompanied visit when intake is enabled. A host, location, timing and
                safety arrangements must be confirmed before you travel.
              </p>
            </article>
            <article className="focus-card">
              <p className="eyebrow">Together online</p>
              <h3>Live session</h3>
              <p>
                Discuss a learning session through the Academy request form. No webcam or meeting
                embed loads here, and a request does not confirm a session.
              </p>
            </article>
            <article className="focus-card">
              <p className="eyebrow">Clearly labelled</p>
              <h3>Simulation</h3>
              <p>
                Explore the simulation links published with our services, courses and projects,
                including what each model can and cannot demonstrate.
              </p>
              <DocumentLink className="text-link" href="/demo">
                Browse simulations and demonstrations
              </DocumentLink>
            </article>
          </div>
          <p className="landing-note">
            We will not ask you to trust hardware you have not seen working. Where a demonstration
            is offered, it will say whether it is real hardware, a live session or a simulation.
          </p>
          <div className="button-row">
            <DocumentLink className="button button-outline" href="/workshop-visit">
              Request a workshop visit
            </DocumentLink>
            <DocumentLink className="text-link" href="/academy/book">
              Request an Academy session
            </DocumentLink>
          </div>
        </LandingSection>

        <LandingSection
          id="faq"
          eyebrow="FAQ"
          title="A few things worth knowing."
          description="Straight answers about our services and about the workflows still being built."
          tone="soft"
        >
          <PublishedFaqs result={faqs} destination="home.faq" />
        </LandingSection>

        <LandingSection
          id="inquiry"
          eyebrow="Account-free inquiry"
          title="Start with a question."
          description="Ask about learning or a project without membership. Entry is available only after privacy, abuse controls and durable intake are reviewed."
        >
          <InquiryForm access={inquiryAccess} source="home" />
        </LandingSection>

        <LandingSection
          id="team"
          eyebrow="Our team and technical skills"
          title="People behind the ideas."
          description="Stratum Stem is starting with seven cofounders. Public profiles and skills need each person’s approval; titles describe responsibilities, not access rights."
        >
          <PublishedTeam
            result={team}
            imageHosts={teamConfig?.imageHosts ?? []}
            linkHosts={teamConfig?.linkHosts ?? []}
          />
          <h3 className="subhead">Reviewed public skills</h3>
          <PublishedTeamSkills result={team} />
          <DocumentLink className="text-link" href="/team">
            Team publication availability
          </DocumentLink>
        </LandingSection>
      </main>

      <footer
        id="contact"
        className="site-footer landing-footer page-gutter"
        aria-labelledby="contact-title"
        data-landing-section="footer"
      >
        <div className="section-inner">
          <div className="landing-footer-grid">
            <div className="landing-footer-brand">
              <Brand />
              <p>
                Engineering services.
                <br />
                Hands-on STEM learning.
              </p>
              <p className="small-note">Local preview · Not launch-ready</p>
            </div>
            <div>
              <h2 id="contact-title">Contact and updates</h2>
              {hasContact ? (
                <ul className="contact-list">
                  {whatsappUrl ? (
                    <li>
                      <a
                        className="text-link"
                        href={whatsappUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Chat on WhatsApp <span aria-hidden="true">↗</span>
                      </a>
                    </li>
                  ) : null}
                  {contact.email ? (
                    <li>
                      <a className="text-link" href={`mailto:${contact.email}`}>
                        {contact.email}
                      </a>
                    </li>
                  ) : null}
                  {contact.phone ? (
                    <li>
                      <a className="text-link" href={`tel:${contact.phone.replace(/[^+\d]/g, "")}`}>
                        {contact.phone}
                      </a>
                    </li>
                  ) : null}
                  {contact.location ? <li>{contact.location}</li> : null}
                </ul>
              ) : (
                <p>
                  {contactPublication.state === "unavailable"
                    ? "Published contact snapshot could not be read; no configured fallback is substituted. This is not proof of withdrawal."
                    : contactPublication.state === "disabled"
                      ? "Reviewed published-contact presentation is disabled."
                      : "No usable enabled organization contact channels are in the current public snapshot."}
                </p>
              )}
              <PublishedOrganisationLinks result={links} />
              <DocumentLink className="text-link" href="/contact">
                Contact and inquiry availability
              </DocumentLink>
            </div>
            <div id="legal">
              <h3>Privacy and terms</h3>
              <p>
                Read the currently published privacy notice and terms at the links below. Browsing
                does not record agreement acceptance or optional consent; inquiry handling is
                explained separately beside the form.
              </p>
              <nav aria-label="Legal document availability">
                <DocumentLink className="text-link" href="/terms">
                  Terms availability
                </DocumentLink>
                <DocumentLink className="text-link" href="/privacy">
                  Privacy notice availability
                </DocumentLink>
              </nav>
              <DocumentLink className="text-link" href="/account">
                Account setup status
              </DocumentLink>
            </div>
          </div>
          <ul className="footer-links" aria-label="Page sections">
            {footerLinks.map((link) => (
              <li key={link.href}>
                <a href={link.href}>{link.label}</a>
              </li>
            ))}
          </ul>
          <div className="landing-footer-bottom">
            <p>Stratum Stem · Engineering Studio &amp; Academy</p>
            <a className="text-link" href="#main">
              Back to top <span aria-hidden="true">↑</span>
            </a>
          </div>
        </div>
      </footer>
    </>
  );
}
