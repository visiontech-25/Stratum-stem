import { DocumentLink } from "@/components/document-link";
import type { ReactNode } from "react";
import { Brand } from "@/components/brand";
import { PublishedContactLinks } from "@/components/published-contact-links";

const publicNavigation = [
  { href: "/services", label: "Services" },
  { href: "/studio", label: "Studio" },
  { href: "/academy", label: "Academy" },
  { href: "/team", label: "Team" },
  { href: "/contact", label: "Contact" },
] as const;

/** Public server shell with published-only contact presentation; no identity lookup or workflow activation.
 * @param introduction Optional server-rendered reviewed introduction; replaces, rather than duplicates, the local title/description.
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
  return (
    <div className="public-page">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="site-header public-header page-gutter">
        <div className="header-inner">
          <DocumentLink href="/" aria-label="Stratum Stem home">
            <Brand />
          </DocumentLink>
          <nav aria-label="Main navigation">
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
          <div className="landing-account public-account">
            <DocumentLink className="button button-small button-outline" href="/login">
              Login
            </DocumentLink>
            <DocumentLink className="button button-small button-outline" href="/register">
              Sign up
            </DocumentLink>
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <div className="public-page-intro page-gutter">
          <div className="section-inner">
            <DocumentLink className="text-link" href="/">
              ← Home
            </DocumentLink>
            <p className="eyebrow">{eyebrow} · Local preview</p>
            {introduction ?? (
              <>
                <h1>{title}</h1>
                <p className="public-page-description">{description}</p>
              </>
            )}
            <p className="small-note">
              Account-free browsing. Opening a page does not submit a request or enable an account.
            </p>
          </div>
        </div>
        {children}
      </main>
      <footer className="public-footer page-gutter">
        <div className="footer-inner">
          <p>Stratum Stem · Engineering Studio & Academy preview</p>
          <PublishedContactLinks />
          <nav aria-label="Public page footer">
            <DocumentLink href="/">Home</DocumentLink>
            <DocumentLink href="/demo" aria-current={current === "/demo" ? "page" : undefined}>
              Simulations and demonstrations
            </DocumentLink>
            <DocumentLink
              href="/contact"
              aria-current={current === "/contact" ? "page" : undefined}
            >
              Contact
            </DocumentLink>
            <DocumentLink href="/account#customer-operations">
              Customer support and account
            </DocumentLink>
            <DocumentLink href="/terms" aria-current={current === "/terms" ? "page" : undefined}>
              Terms availability
            </DocumentLink>
            <DocumentLink
              href="/privacy"
              aria-current={current === "/privacy" ? "page" : undefined}
            >
              Privacy notice availability
            </DocumentLink>
          </nav>
          <p className="small-note">
            These links show current legal document availability. No agreement acceptance or
            optional consent is collected by these pages.
          </p>
        </div>
      </footer>
    </div>
  );
}
