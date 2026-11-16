import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import type { Metadata } from "next";
import { Brand } from "@/components/brand";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { staffRuntimeAvailable } from "@/lib/staff-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Workspace — Stratum admin",
  description:
    "Private workspace entry points, rendered only after current admission is confirmed.",
};

const entryPoints = [
  {
    href: "/login",
    title: "Team sign-in",
    description:
      "Continue with Google or confirmed email and password. Signing in does not create staff membership.",
    action: "Open team sign-in",
  },
  {
    href: "/mfa",
    title: "Authenticator admission",
    description:
      "Explicitly load your verified TOTP factors and request private admission. Current membership and server policy are checked independently.",
    action: "Open MFA admission",
  },
  {
    href: "/staff-reconciliation",
    title: "Own session reconciliation",
    description:
      "Inspect and durably deny the current own Auth-session boundary, then separately request local sign-out. Never renew a stale handle.",
    action: "Open own reconciliation",
  },
  {
    href: "/staff-enrollment",
    title: "Initial own authenticator",
    description:
      "One-shot first-factor setup with durable native reservation and exact challenge settlement. Existing-factor recovery cannot use this path.",
    action: "Open initial own setup",
  },
  {
    href: "/media",
    title: "Media entry portals",
    description:
      "Separate provider video and image pages with exact destinations, versioned drafts and explicit approval/publication. Controls remain default off.",
    action: "Open media portals",
  },
  {
    href: "/profile",
    title: "My public details",
    description:
      "Author only your own public profile and opt-in. Every save requires new approval before publication.",
    action: "Open my profile",
  },
  {
    href: "/members",
    title: "Private member access",
    description:
      "Paged private directory and exact role/section/deactivation changes with fresh own TOTP, owner-only founder authority and immediate old-session revocation.",
    action: "Open member access",
  },
  {
    href: "/invitations",
    title: "Private staff invitations",
    description:
      "Author pending invitations for exact verified Auth identities, rotate/revoke and explicitly authorize one sealed-link delivery with fresh own TOTP. Intended recipient acceptance is separate.",
    action: "Open invitations",
  },
  {
    href: "/team",
    title: "Team publication",
    description:
      "Review and publish exact opted-in profile versions. No membership, credential or private contact editing.",
    action: "Open team review",
  },
  {
    href: "/plans",
    title: "Plans and pricing",
    description:
      "Separate versioned Academy plan display, with explicit approval and publication. No checkout, recurring charge or agreement editing.",
    action: "Open pricing editor",
  },
  {
    href: "/billing",
    title: "Payments and billing",
    description:
      "Explicit retained-evidence payment sheet, full-filter totals and cofounder cost corrections, separately default off. Exact own-TOTP reconciliation remains distinct from live-money sending or audited profit.",
    action: "Open payments and billing",
  },
  {
    href: "/billing/settings",
    title: "Reviewed payment policy",
    description:
      "Cofounder-only fixed policy and method choices with separate save, approval, publication and withdrawal. Existing agreements retain their original reviewed choices.",
    action: "Open payment policy",
  },
  {
    href: "/calendar",
    title: "Shared calendar",
    description:
      "Reviewed entry to the organization’s private Google Calendar for checking availability and editing events or notes. Actual provider sharing remains separately enforced.",
    action: "Open shared calendar",
  },
  {
    href: "/legal",
    title: "Customer legal documents",
    description:
      "Separate cofounder-only versioned terms/privacy authoring and exact replacement. No acceptance, policy activation or staff-document editing.",
    action: "Open legal editor",
  },
  {
    href: "/staff-legal",
    title: "Staff legal documents",
    description:
      "Draft, approve and replace exact reviewed staff documents. Current acknowledgements must be explicitly renewed through separate own-policy requests.",
    action: "Open staff legal editor",
  },
  {
    href: "/staff-policy",
    title: "My staff acknowledgement",
    description:
      "Review exact current staff terms/privacy with own verified TOTP and explicitly acknowledge them. No handle, membership or optional consent is created.",
    action: "Open own policy review",
  },
  {
    href: "/policies",
    title: "Customer onboarding policy",
    description:
      "Separate reviewed policy/notice versions with exact current terms/privacy references. No individual eligibility, consent or account creation.",
    action: "Open policy editor",
  },
  {
    href: "/customer-eligibility",
    title: "Independent customer eligibility",
    description:
      "Review an exact confirmed native identity against current adult-account policy, with genuine evidence, explicit expiry, fresh own TOTP and retained review/revocation history. No automatic account or consent.",
    action: "Open eligibility review",
  },
  {
    href: "/inquiries",
    title: "Inquiry inbox",
    description:
      "Read anonymous inquiries, store replies, explicitly handle records and separately authorize delivery to the stored reply contact.",
    action: "Open inquiry inbox",
  },
  {
    href: "/support",
    title: "Private customer support",
    description:
      "Bounded purpose-filtered queues, exact assignment/status and account-visible replies with fresh own TOTP and retained handling history. No email or data-rights fulfillment.",
    action: "Open customer support",
  },
  {
    href: "/rights",
    title: "Private customer rights review",
    description:
      "Bounded cofounder triage, display-profile correction and exact reviewed page release to the native owner's account, including separately reviewed stored contacts and customer-safe agreements. No contact verification, private billing export, whole-account fulfillment or deletion.",
    action: "Open rights review",
  },
  {
    href: "/content/copy",
    title: "Reviewed site copy",
    description:
      "Fixed Home/Studio/Academy plain-copy keys, exact drafts and separate publication with own TOTP.",
    action: "Open site copy",
  },
  {
    href: "/content/links",
    title: "Reviewed public links",
    description:
      "Finite organisation socials and explicit Cal.com Academy/workshop links; no provider synchronization or secret settings.",
    action: "Open public links",
  },
  {
    href: "/content/services",
    title: "Services",
    description:
      "Reviewed audience, outcomes and fixed discussion destinations, not accepted scope or prices.",
    action: "Open service editor",
  },
  {
    href: "/content/courses",
    title: "Course catalogue",
    description:
      "Reviewed age/skill/mode/outcomes and explicit kit policy; no enrollment, timetable or capacity.",
    action: "Open course editor",
  },
  {
    href: "/content/portfolio",
    title: "Case studies",
    description:
      "Approved public claims, technology tags and evidence limitations, separate from existing media.",
    action: "Open case studies",
  },
  {
    href: "/content/testimonials",
    title: "Permissioned testimonials",
    description:
      "Actual attribution and genuine permission review, never automatic inquiry publication.",
    action: "Open testimonials",
  },
  {
    href: "/audit",
    title: "Redacted audit",
    description:
      "Explicit cofounder-only bounded event summaries using existing audit storage, without actor/target identities or raw details.",
    action: "Open redacted audit",
  },
  {
    href: "/notices",
    title: "System notices",
    description:
      "Actual permission-filtered new/unhandled inquiries and uncertain delivery evidence; no staff push or notification email.",
    action: "Open system notices",
  },
  {
    href: "/demonstrations/acceptance",
    title: "Demonstration acceptance",
    description:
      "Printable blank scope, observed-result and adult-confirmation template for reviewed private record keeping.",
    action: "Open record template",
  },
  {
    href: "/faqs",
    title: "FAQ publication",
    description:
      "Separate plain question/answer drafts with exact Home or Academy destinations. Received inquiries are never automatically published.",
    action: "Open FAQ editor",
  },
  {
    href: "/settings/contact",
    title: "Reviewed contact settings",
    description:
      "Fixed organization channels with exact versions, new genuine reviews, own TOTP and separate approval/publication/withdrawal. No generic keys or inquiry-identity changes.",
    action: "Open contact settings",
  },
  {
    href: "/sessions",
    title: "Private session controls",
    description:
      "Explicitly request your session records, log out or request protected revocation. No records are loaded just by opening the page.",
    action: "Open session controls",
  },
] as const;

/** Workspace behind live private admission; editor data remains independently authorized. */
export default async function HomePage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  const available = staffRuntimeAvailable();
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" tabIndex={-1} className="simple-page admin-workspace page-gutter">
        <Brand />
        <StaffPageNavigation current="/" />
        <section className="admin-workspace-hero" aria-labelledby="workspace-title">
          <p className="eyebrow">Private administration · Stratum Stem</p>
          <h1 id="workspace-title">
            The workspace behind <em>the work.</em>
          </h1>
          <p>
            Choose an implemented workflow. Current private admission was checked before this
            workspace rendered. Every data request and sensitive change still checks its own
            authority; ordinary navigation does not request a new TOTP.
          </p>
          <span className="status-label">
            {available
              ? "Configured requests · Not verified"
              : "Local preview · Requests unavailable"}
          </span>
        </section>
        <section aria-labelledby="entry-points-title" className="admin-entry-section">
          <h2 id="entry-points-title">Access workflows</h2>
          <p className="small-note">
            {available
              ? "Configuration prerequisites were accepted. Hosted Auth, database isolation and operational behavior still require verification."
              : "Required runtime prerequisites are unavailable; internal pages must not render until current private admission can be confirmed."}
          </p>
          <div className="admin-entry-grid">
            {entryPoints.map(({ href, title, description, action }) => (
              <article key={href} className="admin-entry-card">
                <h3>{title}</h3>
                <p>{description}</p>
                <a className="text-link" href={href}>
                  {action} <span aria-hidden="true">→</span>
                </a>
              </article>
            ))}
          </div>
        </section>
        <section className="foundation-notice" aria-labelledby="pending-workspace-title">
          <h2 id="pending-workspace-title">Not yet available</h2>
          <p>
            Separate owned reminder reads and choices now have public controls. The existing
            notice-only scheduled source remains disabled pending its reviews and runtime
            verification; it never creates debt, charges or renews an agreement.
          </p>
          <p>
            Content publication/history, redacted audit, inquiries, owned customer support,
            subscription agreements and exact payment reconciliation have source. Unactivated manual
            transfer/full-refund evidence and exact account-only rights-page releases are also
            authored, not live money sending or whole-account fulfillment. Forward0056 adds
            separately reviewed stored-contact and customer-safe agreement pages; stored contacts
            are not fresh verification or email-delivery permission, and private billing reviews
            remain excluded. Booking uses inquiry requests and team-agreed replies, with optional
            reviewed Cal.com events; no embedded admin calendar or provider synchronization is
            claimed. Explicit renewal and account-only period reminders are available in source, not
            automated reminder emails. Hosted identity provisioning, lost-factor recovery, full
            financial/external rights handling, provider terminal/refund reconciliation and physical
            hardware remain separate blocked or unavailable work. Kenyan payment eligibility, actual
            policies and all runtime behavior still require verification. The later requested
            billing sheet/cost addition has forward0054–0055 source, private current account
            names/references/timestamps, a complete-filter Excel-compatible CSV and default-off
            review; direct Buy Goods/Till automation, replacement Visa/Google Pay checkout,
            completed provider/confirmed-payment refund evidence ingestion and embedded calendar
            notes remain unimplemented. Providers execute refunds outside the application; no
            refund-sending engine is required.
          </p>
          <a className="text-link" href="/setup">
            Read implementation and launch status
          </a>
        </section>
      </main>
    </>
  );
}
