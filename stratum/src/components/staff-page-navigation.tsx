const destinations = [
  { href: "/", label: "Workspace" },
  { href: "/sessions", label: "Private sessions" },
  { href: "/media", label: "Media portals" },
  { href: "/profile", label: "My public profile" },
  { href: "/members", label: "Private member access" },
  { href: "/invitations", label: "Staff invitations" },
  { href: "/team", label: "Team publication" },
  { href: "/billing", label: "Payments and billing" },
  { href: "/billing/settings", label: "Reviewed billing policy" },
  { href: "/calendar", label: "Shared calendar" },
  { href: "/plans", label: "Plans and pricing" },
  { href: "/legal", label: "Customer legal documents" },
  { href: "/staff-legal", label: "Staff legal documents" },
  { href: "/policies", label: "Customer onboarding policy" },
  { href: "/customer-eligibility", label: "Customer eligibility review" },
  { href: "/inquiries", label: "Inquiry inbox" },
  { href: "/support", label: "Customer support" },
  { href: "/rights", label: "Customer rights review" },
  { href: "/audit", label: "Redacted audit" },
  { href: "/notices", label: "System notices" },
  { href: "/demonstrations/acceptance", label: "Demonstration record template" },
  { href: "/demonstrations/live", label: "IoT projects" },
  { href: "/faqs", label: "FAQ publication" },
  { href: "/content/copy", label: "Site copy" },
  { href: "/content/links", label: "Public links and booking" },
  { href: "/content/services", label: "Services" },
  { href: "/content/courses", label: "Courses" },
  { href: "/content/portfolio", label: "Case studies" },
  { href: "/content/testimonials", label: "Testimonials" },
  { href: "/settings/contact", label: "Contact settings" },
  { href: "/setup", label: "Implementation status" },
] as const;

type StaffPage = (typeof destinations)[number]["href"];

/** Internal navigation rendered only after the page's server admission guard; never an authority grant. */
export function StaffPageNavigation({ current }: { current?: StaffPage }) {
  return (
    <nav className="staff-actions staff-navigation" aria-label="Staff access pages">
      {destinations.map(({ href, label }) => (
        <a
          key={href}
          className="text-link"
          href={href}
          aria-current={href === current ? "page" : undefined}
        >
          {label}
        </a>
      ))}
    </nav>
  );
}
