import { StaffDrawer } from "./staff-drawer";

const groups = [
  [
    "Daily work",
    [
      ["/", "Workspace"],
      ["/inquiries", "Inquiry inbox"],
      ["/support", "Customer support"],
      ["/calendar", "Calendar"],
      ["/notices", "System notices"],
    ],
  ],
  [
    "Finance",
    [
      ["/billing", "Payments and billing"],
      ["/billing/settings", "Billing policy"],
      ["/plans", "Plans and pricing"],
    ],
  ],
  [
    "People",
    [
      ["/members", "Member access"],
      ["/invitations", "Staff invitations"],
      ["/team", "Team publication"],
      ["/customer-eligibility", "Customer eligibility"],
      ["/rights", "Customer rights"],
    ],
  ],
  [
    "Website",
    [
      ["/content/copy", "Site copy"],
      ["/content/links", "Links and booking"],
      ["/content/services", "Services"],
      ["/content/courses", "Courses"],
      ["/content/portfolio", "Case studies"],
      ["/content/testimonials", "Testimonials"],
      ["/faqs", "FAQs"],
      ["/media", "Media"],
      ["/settings/contact", "Contact settings"],
    ],
  ],
  [
    "Projects",
    [
      ["/demonstrations/live", "IoT projects"],
      ["/demonstrations/acceptance", "Demonstration record"],
    ],
  ],
  [
    "Policies and system",
    [
      ["/settings", "Settings hub"],
      ["/legal", "Customer documents"],
      ["/staff-legal", "Staff documents"],
      ["/policies", "Onboarding policy"],
      ["/audit", "Audit log"],
      ["/setup", "Setup status"],
    ],
  ],
  [
    "Personal",
    [
      ["/profile", "My public profile"],
      ["/staff-policy", "My acknowledgements"],
      ["/staff-enrollment", "Authenticator setup"],
      ["/staff-reconciliation", "Session recovery"],
    ],
  ],
] as const;

type StaffPage = (typeof groups)[number][1][number][0] | "/sessions";

/** Fixed links only, after live page admission. The selected group starts expanded; links confer no permissions. */
export function StaffPageNavigation({ current }: { current?: StaffPage }) {
  return (
    <StaffDrawer accountCurrent={current === "/sessions"}>
      <nav className="staff-navigation" aria-label="Staff access pages">
        {groups.map(([name, links]) => (
          <details
            key={name}
            open={name === "Daily work" || links.some(([href]) => href === current)}
          >
            <summary>{name}</summary>
            {links.map(([href, label]) => (
              <a key={href} href={href} aria-current={href === current ? "page" : undefined}>
                {label}
              </a>
            ))}
          </details>
        ))}
      </nav>
    </StaffDrawer>
  );
}
