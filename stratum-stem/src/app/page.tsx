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
import { SiteMobileNav } from "@/components/site-mobile-nav";
import { TermsScrollBox } from "@/components/terms-scroll-box";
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
  techMarquee,
} from "@/lib/landing-content";
import { StructuredData } from "@/components/structured-data";
import { buildFaqJsonLd } from "@/lib/seo";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type Tile = { readonly icon: string; readonly title: string; readonly text: string };

const headerNavLinks = [
  { href: "/services", label: "Services" },
  { href: "/studio", label: "Studio" },
  { href: "/academy/classes", label: "Academy" },
  { href: "#demo", label: "Demo" },
  { href: "/contact", label: "Contact" },
] as const;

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

/** Public landing page pairing live CMS/catalogue feeds with studio visuals and auto-driving CSS animations. */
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
  const hasPublishedMedia = media.state === "published" && media.items.length > 0;

  return (
    <>
      <StructuredData data={buildFaqJsonLd()} />
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header landing-header page-gutter" data-landing-section="header">
        <div className="header-inner">
          <DocumentLink href="/" aria-label="Stratum Stem home">
            <Brand />
          </DocumentLink>
          <nav className="desktop-nav" aria-label="Main navigation">
            <DocumentLink href="/services">Services</DocumentLink>
            <DocumentLink href="/studio">Studio</DocumentLink>
            <DocumentLink href="/academy/classes">Academy</DocumentLink>
            <a href="#demo">Demo</a>
            <DocumentLink href="/contact">Contact</DocumentLink>
          </nav>
          <div className="landing-account desktop-account">
            <AccountDocumentLink className="button button-small button-outline" href="/login">
              Login
            </AccountDocumentLink>
            <AccountDocumentLink className="button button-small button-primary" href="/register">
              Get started
            </AccountDocumentLink>
          </div>
          <SiteMobileNav
            links={headerNavLinks}
            primaryAction={{ href: "#inquiry", label: "Start an inquiry" }}
          />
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
                <span className="accent-dot" aria-hidden="true" /> Stratum Stem · Studio &amp;
                Academy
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
                      Custom electronics, embedded firmware, connected IoT systems, and hands-on
                      STEM learning—built and tested on real hardware for learners, schools, and
                      engineering teams.
                    </p>
                  </>
                }
              />
              <div className="hero-context" aria-label="Our focus">
                <span>Custom PCB, Firmware &amp; IoT</span>
                <span>Hands-on STEM Labs</span>
              </div>
              <div className="button-row">
                <DocumentLink className="button button-primary" href="/studio">
                  Engineering Studio{" "}
                  <span className="btn-arrow" aria-hidden="true">
                    ↗
                  </span>
                </DocumentLink>
                <DocumentLink className="button button-outline" href="/academy">
                  Explore Academy{" "}
                  <span className="btn-arrow" aria-hidden="true">
                    ↗
                  </span>
                </DocumentLink>
              </div>
            </div>

            <div className="hero-visual" aria-label="Hardware lab and live telemetry preview">
              <div className="hero-visual-frame">
                {/* Fixed local asset uses native picture markup to comply with strict CSP img-src 'self' and no inline styles. */}
                <picture>
                  <img
                    src="/showcase/pcb-hardware.jpg"
                    alt="Matte-black STM32 printed circuit board with gold traces and oscilloscope probe"
                    className="hero-visual-img"
                    width={1280}
                    height={800}
                    fetchPriority="high"
                  />
                </picture>
                <div className="hero-scan-line" aria-hidden="true" />
                <div className="hero-visual-scrim" aria-hidden="true" />
                <div className="hero-visual-overlay">
                  <div className="hero-wave" aria-hidden="true">
                    <span className="wave-bar wave-bar-1" />
                    <span className="wave-bar wave-bar-2" />
                    <span className="wave-bar wave-bar-3" />
                    <span className="wave-bar wave-bar-4" />
                    <span className="wave-bar wave-bar-5" />
                    <span className="wave-bar wave-bar-6" />
                    <span className="wave-bar wave-bar-7" />
                    <span className="wave-bar wave-bar-8" />
                  </div>
                  <div className="hero-visual-caption">
                    <span className="mono">LEARN · CONNECT · MAKE</span>
                    <strong>Hardware &amp; Firmware Prototyping</strong>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="marquee-shell" aria-label="Engineering and learning capabilities">
            <div className="marquee-track">
              <ul className="marquee-list">
                {techMarquee.map((item) => (
                  <li key={item}>
                    <span className="marquee-sep" aria-hidden="true" />
                    {item}
                  </li>
                ))}
              </ul>
              <ul className="marquee-list" aria-hidden="true">
                {techMarquee.map((item) => (
                  <li key={`dup-${item}`}>
                    <span className="marquee-sep" aria-hidden="true" />
                    {item}
                  </li>
                ))}
              </ul>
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
          eyebrow="Two focused paths"
          title="Built for makers, teams, and learners."
          description="Bring a hardware problem to solve or a skill you want to master. Scope, schedule, and pricing are agreed clearly before any project begins."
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
                <ul className="service-topics" aria-label={`${path.title} focus`}>
                  {path.topics.map((topic) => (
                    <li key={topic}>{topic}</li>
                  ))}
                </ul>
                <DocumentLink className="text-link service-link" href={`/${path.id}`}>
                  Explore {path.title}{" "}
                  <span className="btn-arrow" aria-hidden="true">
                    ↗
                  </span>
                </DocumentLink>
                <p className="card-detail">{path.note}</p>
              </article>
            ))}
          </div>
          <PublishedContentCatalogue result={services} portal="services" />
          <div className="capability-columns">
            <div className="capability-group">
              <h3>Engineering Studio capabilities</h3>
              <TileGrid
                tiles={studioCapabilities}
                label="Engineering Studio areas of work"
                columns={3}
              />
            </div>
            <div className="capability-group">
              <h3>Academy learning tracks</h3>
              <TileGrid tiles={academyAreas} label="Academy learning areas" columns={4} />
            </div>
          </div>
          <div className="steps-block">
            <h3>How we work</h3>
            <ol className="steps" aria-label="How we work">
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
          </div>
        </LandingSection>

        <LandingSection
          id="showcase"
          eyebrow="Showcase"
          title="Inside the bench & lab."
          description="Explore our focus areas across custom hardware, ruggedized IoT nodes, STEM teaching benches, and telemetry dashboards."
        >
          {hasPublishedMedia ? (
            <PublishedMedia result={media} imageHosts={imageHosts} />
          ) : (
            <>
              <div className="gallery-grid" aria-label="Studio and Academy showcase gallery">
                {showcaseSlots.map((slot) => (
                  <article className="gallery-card" key={slot.title}>
                    <div className="gallery-media">
                      <picture>
                        <img
                          src={slot.image}
                          alt={slot.alt}
                          className="gallery-img"
                          width={800}
                          height={500}
                          loading="lazy"
                        />
                      </picture>
                      <div className="gallery-scrim" aria-hidden="true" />
                      <div className="gallery-overlay">
                        <span className="mono">{slot.tag}</span>
                        <h3>{slot.title}</h3>
                      </div>
                    </div>
                    <p className="gallery-caption">{slot.text}</p>
                  </article>
                ))}
              </div>
              <p className="small-note">
                Studio concept visuals shown above. Published project videos and approved client
                photos appear here automatically as they are added.
              </p>
            </>
          )}
        </LandingSection>

        <LandingSection
          id="courses"
          eyebrow="Academy"
          title="Learn on real hardware."
          description="Every course makes the expectations crystal clear: audience, skills, schedule, and kit policy."
          tone="soft"
        >
          <TileGrid tiles={learningAreas} label="Core learning areas" columns={4} />
          <div className="landing-grid landing-grid-two">
            <div className="checklist-card">
              <h3>Included on every course page</h3>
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
          <div className="button-row">
            <DocumentLink className="button button-primary" href="/academy/classes">
              Browse course catalogue{" "}
              <span className="btn-arrow" aria-hidden="true">
                ↗
              </span>
            </DocumentLink>
            <DocumentLink className="text-link" href="/academy/book">
              Request a cohort or session
            </DocumentLink>
          </div>
        </LandingSection>

        <LandingSection
          id="proof"
          eyebrow="Standards"
          title="Engineered for trust."
          description="Practical hardware, clean documentation, and honest demonstrations at every stage."
        >
          <TileGrid tiles={standards} label="Our working standards" columns={4} />
          <PublishedContentCatalogue result={portfolio} portal="portfolio" />
          <PublishedTestimonials result={testimonials} audience="general" />
        </LandingSection>

        <LandingSection
          id="pricing"
          eyebrow="Pricing"
          title="Transparent scope and costs."
          description="Published plans separate tuition or engineering fees from optional hardware kits and fabrication."
          tone="soft"
        >
          <ul className="disclosure-grid" aria-label="What every published price shows">
            {priceDisclosures.map((item) => (
              <li key={item.title}>
                <h4>{item.title}</h4>
                <p>{item.text}</p>
              </li>
            ))}
          </ul>
          <PublishedPlans result={plans} />
          <div className="button-row">
            <DocumentLink className="button button-outline" href="/academy/plans">
              View published plans{" "}
              <span className="btn-arrow" aria-hidden="true">
                ↗
              </span>
            </DocumentLink>
            <a className="text-link" href="#inquiry">
              Ask a pricing question
            </a>
          </div>
        </LandingSection>

        <LandingSection
          id="demo"
          eyebrow="Demonstrations"
          title="See systems working live."
          description="Choose an in-person workshop visit, an online session discussion, or a clearly labelled circuit simulation."
        >
          <div className="landing-grid landing-grid-three">
            <article className="focus-card demo-card">
              <p className="eyebrow">In person</p>
              <h3>Workshop visit</h3>
              <p>
                Tour the bench and discuss your prototype or curriculum goals with our team in
                person.
              </p>
              <DocumentLink className="text-link" href="/workshop-visit">
                Request a visit{" "}
                <span className="btn-arrow" aria-hidden="true">
                  ↗
                </span>
              </DocumentLink>
            </article>
            <article className="focus-card demo-card">
              <p className="eyebrow">Online</p>
              <h3>Live session</h3>
              <p>
                Coordinate a tailored Academy walkthrough or engineering scoping call for your team
                or school.
              </p>
              <DocumentLink className="text-link" href="/academy/book">
                Request a session{" "}
                <span className="btn-arrow" aria-hidden="true">
                  ↗
                </span>
              </DocumentLink>
            </article>
            <article className="focus-card demo-card">
              <p className="eyebrow">Interactive</p>
              <h3>Simulations</h3>
              <p>
                Explore published circuit and firmware simulations—always labelled with model
                boundaries.
              </p>
              <DocumentLink className="text-link" href="/demo">
                Browse simulations{" "}
                <span className="btn-arrow" aria-hidden="true">
                  ↗
                </span>
              </DocumentLink>
            </article>
          </div>
        </LandingSection>

        <LandingSection
          id="faq"
          eyebrow="FAQ"
          title="Common questions."
          description="Quick answers about our Studio projects, Academy sessions, hardware kits, and privacy."
          tone="soft"
        >
          <PublishedFaqs result={faqs} destination="home.faq" />
        </LandingSection>

        <LandingSection
          id="inquiry"
          eyebrow="Get in touch"
          title="Start with a question."
          description="Tell us what you want to build or learn—no account needed to reach out."
        >
          <div className="inquiry-split">
            <div className="inquiry-split-main">
              <InquiryForm access={inquiryAccess} source="home" />
            </div>
            <div className="inquiry-split-aside">
              <TermsScrollBox compact id="home-terms" />
            </div>
          </div>
        </LandingSection>

        <LandingSection
          id="team"
          eyebrow="Team"
          title="People behind the builds."
          description="Founded by a multidisciplinary team spanning embedded systems, PCB layout, industrial automation, software, and STEM education."
          tone="soft"
        >
          <PublishedTeam
            result={team}
            imageHosts={teamConfig?.imageHosts ?? []}
            linkHosts={teamConfig?.linkHosts ?? []}
          />
          <PublishedTeamSkills result={team} />
          <DocumentLink className="text-link" href="/team">
            View team page{" "}
            <span className="btn-arrow" aria-hidden="true">
              ↗
            </span>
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
          <div className="site-footer-grid">
            <div className="landing-footer-brand">
              <Brand />
              <p>
                Applied hardware engineering, secure IoT systems, and hands-on STEM education for
                individuals, schools, and organisations.
              </p>
              <PublishedOrganisationLinks result={links} />
            </div>
            <div>
              <h2>Engineering Studio</h2>
              <ul className="footer-col-list">
                <li>
                  <DocumentLink href="/services">Services overview</DocumentLink>
                </li>
                <li>
                  <DocumentLink href="/studio">Prototyping &amp; firmware</DocumentLink>
                </li>
                <li>
                  <DocumentLink href="/demo">Live demos &amp; simulations</DocumentLink>
                </li>
                <li>
                  <DocumentLink href="/workshop-visit">Workshop visits</DocumentLink>
                </li>
              </ul>
            </div>
            <div>
              <h2>Academy</h2>
              <ul className="footer-col-list">
                <li>
                  <DocumentLink href="/academy">Academy overview</DocumentLink>
                </li>
                <li>
                  <DocumentLink href="/academy/classes">Course catalogue</DocumentLink>
                </li>
                <li>
                  <DocumentLink href="/academy/plans">Published plans</DocumentLink>
                </li>
                <li>
                  <DocumentLink href="/academy/book">Request a session</DocumentLink>
                </li>
              </ul>
            </div>
            <div>
              <h2 id="contact-title">Contact &amp; Legal</h2>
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
                      <a className="text-link" href={`mailto:${encodeURIComponent(contact.email)}`}>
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
                <p className="footer-muted-note">
                  {contactPublication.state === "unavailable"
                    ? "Published contact details are temporarily unavailable."
                    : "Direct channels appear here once published."}
                </p>
              )}
              <ul className="footer-col-list">
                <li>
                  <DocumentLink href="/contact">Contact page</DocumentLink>
                </li>
                <li>
                  <DocumentLink href="/team">Team</DocumentLink>
                </li>
                <li>
                  <DocumentLink href="/terms">Customer terms</DocumentLink>
                </li>
                <li>
                  <DocumentLink href="/privacy">Privacy notice</DocumentLink>
                </li>
                <li>
                  <DocumentLink href="/account">Customer account</DocumentLink>
                </li>
                <li>
                  <DocumentLink href="/account/settings">Settings &amp; policies</DocumentLink>
                </li>
              </ul>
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
            <p>© {new Date().getFullYear()} Stratum Stem · Engineering Studio &amp; Academy</p>
            <a className="text-link" href="#main">
              Back to top <span aria-hidden="true">↑</span>
            </a>
          </div>
        </div>
      </footer>
    </>
  );
}
