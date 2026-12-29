import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import Link from "next/link";
import { StaffPageNavigation } from "@/components/staff-page-navigation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Readiness checklist — Stratum admin",
  robots: { index: false, follow: false },
};

const builtAreas = [
  {
    title: "Authentication & staff access",
    detail:
      "Password and Google sign-in flows, browser-bound callbacks, TOTP MFA admission, session lists, revocation, invitations, and recovery procedures are built in source.",
  },
  {
    title: "Content, Academy & showcase",
    detail:
      "Services, courses, case studies, testimonials, FAQs, media links, contact details, and public team profiles have dedicated review-and-publish workflows.",
  },
  {
    title: "Billing, plans & policy records",
    detail:
      "Published pricing plans, transaction sheets, CSV exports, receipt notices, Paystack checkout wiring, customer terms, privacy notices, and onboarding policies are implemented.",
  },
  {
    title: "Live IoT dashboards & demonstrations",
    detail:
      "Multi-project MQTT connection settings, configurable telemetry buckets, and verification-before-publish controls keep broker credentials isolated on the backend.",
  },
] as const;

const launchChecks = [
  {
    label: "Live sign-in, MFA & callback review",
    href: "/staff-enrollment",
    detail:
      "Verify real email/Google login, TOTP authenticator checks, and session revocation on your live domain before flipping runtime review flags to true.",
  },
  {
    label: "Domain & search visibility",
    href: "/settings/contact",
    detail:
      "Set your production HTTPS origin in environment settings and enable SITE_INDEXABLE=true on the public site once legal notices and copy are approved.",
  },
  {
    label: "Customer terms & privacy publication",
    href: "/legal",
    detail:
      "Publish approved versioned terms and privacy notices so visitors and customers see finalized legal wording.",
  },
  {
    label: "Billing & checkout verification",
    href: "/billing/settings",
    detail:
      "Confirm Paystack merchant activation, currency rules, and receipt email delivery before enabling live customer checkout.",
  },
  {
    label: "Team roles & permissions",
    href: "/members",
    detail:
      "Audit cofounder ownership and least-privilege staff permissions before inviting additional team members.",
  },
] as const;

/** Internal readiness checklist behind live private admission; links confer no extra permissions. */
export default async function SetupPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" tabIndex={-1} className="page-gutter">
        <StaffPageNavigation current="/setup" />
        <div className="workspace-header">
          <div>
            <p className="eyebrow">Private administration · Launch checklist</p>
            <h1>System readiness</h1>
            <p className="workspace-lead">
              The public website and this private admin portal deploy independently. Use this
              checklist to verify live services before opening public traffic and payments.
            </p>
          </div>
          <div className="staff-actions">
            <Link className="button button-primary" href="/settings">
              Open settings hub
            </Link>
            <Link className="button button-outline" href="/">
              Back to workspace
            </Link>
          </div>
        </div>

        <section className="settings-card" aria-labelledby="built-title">
          <h2 id="built-title">Built in application source</h2>
          <p className="settings-card-desc">
            These workflows are authored locally and remain fail-closed until their live checks and
            review switches are completed.
          </p>
          <div className="readiness-grid">
            {builtAreas.map((item) => (
              <article className="readiness-item" key={item.title}>
                <h3>{item.title}</h3>
                <p>{item.detail}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="settings-card" aria-labelledby="pending-title">
          <h2 id="pending-title">Required before live production launch</h2>
          <p className="settings-card-desc">
            Complete each verification step on your deployed HTTPS origins before enabling customer
            sign-in, payments, or search indexing.
          </p>
          <div className="settings-link-list">
            {launchChecks.map((check) => (
              <Link href={check.href} key={check.href}>
                <span>
                  <strong>{check.label}</strong>
                  <small>{check.detail}</small>
                </span>
                <span aria-hidden="true">→</span>
              </Link>
            ))}
          </div>
        </section>

        <section className="foundation-notice" aria-labelledby="boundary-title">
          <h2 id="boundary-title">Security boundary note</h2>
          <p>
            This status page validates private admission without changing stored records or
            publishing customer data. Broker credentials, database secrets, and admin controls stay
            isolated from the public website, and unverified runtime switches stay disabled by
            default.
          </p>
        </section>
      </main>
    </>
  );
}
