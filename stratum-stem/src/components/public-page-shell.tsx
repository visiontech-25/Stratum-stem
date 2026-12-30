import { DocumentLink } from "@/components/document-link";
import type { ReactNode } from "react";
import { Brand } from "@/components/brand";
import { PublishedContactLinks } from "@/components/published-contact-links";
import { SiteMobileNav } from "@/components/site-mobile-nav";

const publicNavigation = [
  { href: "/services", label: "Services" },
  { href: "/studio", label: "Studio" },
  { href: "/academy", label: "Academy" },
  { href: "/demo", label: "Demo" },
  { href: "/team", label: "Team" },
  { href: "/contact", label: "Contact" },
] as const;

/** Public server shell with responsive navigation, published contacts, and multi-column footer.
 * @param introduction Optional server-rendered reviewed introduction; replaces local title/description.
 */
export function PublicPageShell({
  current,
  eyebrow,
  title,
  description,
  introduction,
  children,
}: {
  current: string;
  eyebrow: string;
  title: string;
  description: string;
  introduction?: ReactNode;
  children: ReactNode;
}) {
  const mobileLinks = publicNavigation.map((item) => ({
    href: item.href,
    label: item.label,
    current: current === item.href || current.startsWith(`${item.href}/`),
  }));

  return (
    <div className="public-page">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header landing-header public-header page-gutter">
        <div className="header-inner">
          <DocumentLink href="/" aria-label="Stratum Stem home">
            <Brand />
          </DocumentLink>
          <nav className="desktop-nav" aria-label="Main navigation">
            {publicNavigation.map(({ href, label }) => (
              <a
                key={href}
                href={href}
                aria-current={
                  current === href
                    ? "page"
                    : current.startsWith(`${href}/`)
                      ? "location"
                      : undefined
                }
              >
                {label}
              </a>
            ))}
          </nav>
          <div className="landing-account public-account desktop-account">
            <DocumentLink className="button button-small button-outline" href="/login">
              Login
            </DocumentLink>
            <DocumentLink className="button button-small button-primary" href="/register">
              Get started
            </DocumentLink>
          </div>
          <SiteMobileNav
            links={mobileLinks}
            primaryAction={{ href: "/contact#contact-inquiry", label: "Start an inquiry" }}
          />
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <div className="public-page-intro page-gutter">
          <div className="section-inner">
            <DocumentLink className="text-link intro-back-link" href="/">
              ← Back to home
            </DocumentLink>
            <p className="eyebrow">{eyebrow}</p>
            {introduction ?? (
              <>
                <h1>{title}</h1>
                <p className="public-page-description">{description}</p>
              </>
            )}
          </div>
        </div>
        {children}
      </main>
      <footer className="site-footer landing-footer public-footer page-gutter">
        <div className="section-inner">
          <div className="site-footer-grid">
            <div className="landing-footer-brand">
              <Brand />
              <p>
                Applied hardware engineering, secure IoT systems, and hands-on STEM education for
                builders, schools, and teams.
              </p>
            </div>
            <div>
              <h2>Engineering Studio</h2>
              <ul className="footer-col-list">
                <li>
                  <DocumentLink href="/services">Services overview</DocumentLink>
                </li>
                <li>
                  <DocumentLink href="/studio">Studio &amp; prototyping</DocumentLink>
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
              <h2>Company &amp; Legal</h2>
              <ul className="footer-col-list">
                <li>
                  <DocumentLink href="/team">Team</DocumentLink>
                </li>
                <li>
                  <DocumentLink
                    href="/contact"
                    aria-current={current === "/contact" ? "page" : undefined}
                  >
                    Contact
                  </DocumentLink>
                </li>
                <li>
                  <DocumentLink
                    href="/terms"
                    aria-current={current === "/terms" ? "page" : undefined}
                  >
                    Customer terms
                  </DocumentLink>
                </li>
                <li>
                  <DocumentLink
                    href="/privacy"
                    aria-current={current === "/privacy" ? "page" : undefined}
                  >
                    Privacy notice
                  </DocumentLink>
                </li>
                <li>
                  <DocumentLink href="/account">Customer account</DocumentLink>
                </li>
                <li>
                  <DocumentLink href="/account/settings">Settings &amp; policies</DocumentLink>
                </li>
              </ul>
              <PublishedContactLinks />
            </div>
          </div>
          <div className="landing-footer-bottom">
            <p>© {new Date().getFullYear()} Stratum Stem · Engineering Studio &amp; Academy</p>
            <a className="text-link" href="#main">
              Back to top <span aria-hidden="true">↑</span>
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
