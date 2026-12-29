import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata = {
  title: "Workspace — Stratum admin",
  robots: { index: false, follow: false },
};

const shortcuts = [
  [
    "Daily operations",
    [
      ["/inquiries", "Inquiry inbox", "Read messages and prepare replies"],
      ["/support", "Customer support", "Review requests and follow up"],
      ["/billing", "Payments & billing", "View transactions and export records"],
      ["/calendar", "Shared calendar", "Check team availability"],
      ["/notices", "System notices", "Review items needing attention"],
    ],
  ],
  [
    "Website & Academy",
    [
      ["/content/copy", "Site copy", "Edit home, Studio, and Academy text"],
      ["/content/services", "Services & catalogue", "Manage published Engineering Studio offerings"],
      ["/content/courses", "Courses", "Update classes, schedules, and kit guidance"],
      ["/demonstrations/live", "IoT live projects", "Configure telemetry dashboards and approvals"],
      ["/faqs", "FAQs & media", "Maintain questions and showcase links"],
    ],
  ],
  [
    "Settings, team & policies",
    [
      ["/settings", "All settings hub", "Organization, billing, legal, and security settings"],
      ["/settings/contact", "Contact settings", "Email, phone, location, and WhatsApp"],
      ["/legal", "Customer legal docs", "Terms of service and privacy notice"],
      ["/members", "Member access", "Review roles, permissions, and staff invites"],
      ["/setup", "Readiness checklist", "Track verification and launch status"],
    ],
  ],
] as const;

/** Only show the signed-in user's display details after native admission. No business records load here. */
export default async function HomePage() {
  let self = { email: "", displayName: "" };
  if (
    !(await requireStaffPageAdmission((user) => {
      self = user;
    }))
  )
    return <StaffPageUnavailable />;
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" tabIndex={-1} className="page-gutter">
        <StaffPageNavigation current="/" />
        <div className="workspace-header">
          <div>
            <p className="eyebrow">Private administration</p>
            <h1>Workspace</h1>
            <p className="workspace-lead">
              Manage inquiries, courses, billing, live IoT dashboards, legal documents, and site
              settings from one place.
            </p>
          </div>
          <div className="staff-actions">
            <a className="button button-primary" href="/settings">
              Open settings hub
            </a>
            <a className="button button-outline" href="/setup">
              Readiness checklist
            </a>
          </div>
        </div>
        <section className="staff-identity">
          <span aria-hidden="true">
            {Array.from(self.displayName || self.email)[0]?.toUpperCase()}
          </span>
          <div>
            <h2>
              <bdi>{self.displayName || self.email}</bdi>
            </h2>
            <p>
              {self.displayName && (
                <>
                  <bdi>{self.email}</bdi> ·{" "}
                </>
              )}
              Staff access · MFA verified
            </p>
          </div>
          <div className="staff-actions">
            <a href="/sessions">My sessions</a>
            <a href="/profile">Public profile</a>
          </div>
        </section>
        <div className="workspace-links workspace-links-3">
          {shortcuts.map(([title, links]) => (
            <section key={title}>
              <h2>{title}</h2>
              {links.map(([href, label, detail]) => (
                <a href={href} key={href}>
                  <span>
                    <strong>{label}</strong>
                    <small>{detail}</small>
                  </span>
                  <span aria-hidden="true">→</span>
                </a>
              ))}
            </section>
          ))}
        </div>
      </main>
    </>
  );
}
