import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { DocumentLink } from "@/components/document-link";
import { StaffSignOut } from "@/components/staff-sign-out";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata = {
  title: "Settings & configuration — Stratum admin",
  robots: { index: false, follow: false },
};

const settingCategories = [
  {
    title: "Organization & contact",
    description:
      "Public contact details, WhatsApp button, booking links, and published team profiles.",
    items: [
      ["/settings/contact", "Contact settings", "Email, phone, location, and WhatsApp link"],
      ["/content/links", "Links & booking", "External organization links and booking URLs"],
      ["/team", "Team publication", "Approve which member profiles appear publicly"],
    ],
  },
  {
    title: "Billing & pricing policy",
    description: "Configure published Academy plans, payment policies, and transaction records.",
    items: [
      [
        "/billing/settings",
        "M-Pesa Buy Goods & billing",
        "Till number, payment instructions and approval history",
      ],
      ["/plans", "Plans & pricing", "Create and publish customer plan options"],
      ["/billing", "Payments & billing", "Inspect receipts, reconciliation, and CSV exports"],
    ],
  },
  {
    title: "Policies, terms & legal",
    description:
      "Maintain versioned customer terms, privacy notices, staff policies, and onboarding rules.",
    items: [
      ["/legal", "Customer documents", "Publish terms of service and privacy notices"],
      ["/staff-legal", "Staff documents", "Internal legal notices and acknowledgements"],
      ["/policies", "Onboarding policy", "Customer eligibility and onboarding disclosures"],
      ["/staff-policy", "My acknowledgements", "Review your signed staff policy records"],
    ],
  },
  {
    title: "Access, security & MFA",
    description:
      "Control staff roles, invitations, authenticator setup, and active sign-in sessions.",
    items: [
      ["/members", "Member access", "Review team roles and least-privilege permissions"],
      ["/invitations", "Staff invitations", "Invite verified identities to the admin workspace"],
      ["/staff-enrollment", "Authenticator setup", "Manage TOTP multi-factor authentication"],
      ["/sessions", "My sessions", "Inspect active sessions and revoke unused devices"],
      ["/staff-reconciliation", "Session recovery", "Reconcile stale session handles safely"],
    ],
  },
  {
    title: "Website & academy content",
    description:
      "Edit homepage copy, services, courses, case studies, FAQs, media links, and live demos.",
    items: [
      ["/content/copy", "Site copy", "Headlines and introductions for public pages"],
      ["/content/services", "Services catalogue", "Manage published Engineering Studio offerings"],
      ["/content/courses", "Courses catalogue", "Edit Academy courses, schedules, and kit rules"],
      [
        "/content/portfolio",
        "Case studies & demos",
        "Publish project stories and IoT dashboard links",
      ],
      ["/content/testimonials", "Testimonials", "Manage permissioned client feedback"],
      ["/faqs", "FAQs", "Edit public questions and answers"],
      ["/media", "Media library", "Curate approved image and video showcase links"],
    ],
  },
  {
    title: "System & readiness",
    description: "Check implementation status, audit history, notices, and customer data requests.",
    items: [
      [
        "/demonstrations/live#mqtt-setup",
        "MQTT connections",
        "Set up broker credentials for a saved IoT project",
      ],
      ["/calendar", "Shared calendar", "Team tasks and plans in Google Calendar"],
      ["/setup", "Setup & readiness", "Check service configuration and remaining launch steps"],
      ["/audit", "Audit log", "Inspect redacted administrative activity history"],
      ["/notices", "System notices", "Monitor items requiring staff follow-up"],
      ["/customer-eligibility", "Customer eligibility", "Review account eligibility status"],
      ["/rights", "Customer rights", "Handle export, access, and deletion requests"],
    ],
  },
] as const;

/** Central Settings & Configuration hub behind live staff admission; links confer no extra permissions. */
export default async function SettingsHubPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" tabIndex={-1} className="page-gutter">
        <StaffPageNavigation current="/settings" />
        <div className="workspace-header">
          <div>
            <p className="eyebrow">Administration</p>
            <h1>Settings &amp; configuration</h1>
            <p className="workspace-lead">
              Every organization, billing, policy, security, and website setting in one organized
              directory.
            </p>
          </div>
          <div className="staff-actions">
            <DocumentLink className="button button-outline" href="/">
              Back to workspace
            </DocumentLink>
            <a className="button button-primary" href="/setup">
              View readiness checklist
            </a>
          </div>
        </div>
        <div className="settings-grid">
          <section className="settings-card" aria-labelledby="staff-sign-out">
            <h2 id="staff-sign-out">This browser</h2>
            <p>You’re signed out after 15 minutes of inactivity.</p>
            <StaffSignOut />
            <a className="text-link" href="/sessions">
              Manage other sessions
            </a>
          </section>
          {settingCategories.map((category) => (
            <section className="settings-card" key={category.title}>
              <h2>{category.title}</h2>
              <p className="settings-card-desc">{category.description}</p>
              <div className="settings-link-list">
                {category.items.map(([href, label, detail]) => (
                  <a href={href} key={href}>
                    <span>
                      <strong>{label}</strong>
                      <small>{detail}</small>
                    </span>
                    <span aria-hidden="true">→</span>
                  </a>
                ))}
              </div>
            </section>
          ))}
        </div>
      </main>
    </>
  );
}
