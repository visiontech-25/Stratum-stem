import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { StaffPageNavigation } from "@/components/staff-page-navigation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Implementation status", robots: { index: false, follow: false } };

/** Internal source-status page behind live private admission; not public launch or health evidence. */
export default async function SetupPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" tabIndex={-1} className="simple-page page-gutter">
        <Brand />
        <StaffPageNavigation current="/setup" />
        <p className="eyebrow">Private administration · Foundation status</p>
        <h1>
          Not an operational
          <br />
          <em>admin system yet.</em>
        </h1>
        <p>
          The public customer application and this private admin application are intended to
          install, build and deploy independently. Hosted Supabase Postgres/Auth is the intended
          identity and storage service. This page checks current private admission but does not
          prove the hosted service is configured correctly or verified. The local Supabase folder is
          only for account-setup Markdown and reviewed PostgreSQL SQL, never application code or
          dependencies. Removing that local folder must not affect either app; changing the hosted
          service can. Separate origins do not establish authorization.
        </p>
        <section className="foundation-notice" aria-labelledby="authored-title">
          <h2 id="authored-title">Authored locally, not verified</h2>
          <p>
            Password and Google sign-in requests, a browser-bound callback, TOTP admission and
            explicit session list/logout/revocation controls now have application source. These
            workflows have not been exercised against hosted Auth, shared abuse controls or the
            restricted database. Configuration prerequisites do not prove access or readiness.
          </p>
          <p>
            Login and MFA expose only pre-admission assistance. Internal pages check signed/live
            Auth and native private admission, then roll back render-time activity and audit writes;
            session history is never published on render. Unconfigured requests remain disabled.
            Intended-existing-identity invitations, initial own-factor enrollment and stale-handle
            reconciliation now have source. Staff credential/factor recovery follows the selected
            operator-only procedure while preserving the existing user identity. That procedure
            remains unexercised; new Auth identity provisioning remains unfinished.
          </p>
          <p>
            Reviewed content/catalogue, redacted audit, inquiries, customer support/rights triage,
            owned subscription agreements, exact payment reconciliation and cofounder billing-policy
            controls also have separately authorized source. The explicit billing receipt command
            invokes one retained, previously authorized notice; provider acceptance is not inbox
            delivery. None of these workflows has current runtime verification. Original-policy late
            activation, still-open overdue manual code reporting, unactivated manual transfer
            resolution and reviewed full-refund evidence now have source. Refund evidence does not
            send money or reverse a confirmed subscription. Exact reviewed rights pages can be
            released to the native owner&apos;s account; forward0056 adds stored-contact and
            customer-safe agreement pages with separate default-off SQL/privacy reviews. Contacts
            are not fresh verification or email-delivery authority; private billing reviews and
            provider codes stay excluded. This is not complete financial/external data-rights
            fulfillment. Booking uses the existing inquiry request-and-reply workflow. The private
            calendar entry opens the selected shared Google Calendar workspace; staff edit events
            and notes in Google and explicitly reply to inquiries. Google sharing and staff access
            still need review. Explicit renewal and separate account-only/email period reminder
            choices are authored. Notice-only scheduled reminder source exists with default-off
            reviews; email delivery and platform behavior remain unverified and unavailable. The
            additional payment sheet/full-filter totals and append-only cofounder costs have local
            source in the existing billing workflow and forward0054–0055, with a separate
            default-off review. Private current account names, actual transaction references and
            timestamps, plus a complete-filter Excel-compatible CSV are authored. Downloads cannot
            be revoked by signing out. These are retained-evidence cash calculations, not audited
            profit or money-moving/refund execution. Provider/confirmed-payment completed-refund
            evidence ingestion and direct Safaricom Buy Goods/Till automation remain unimplemented
            pending verified provider prerequisites. Calendar embedding and synchronization are
            outside the selected workflow. Paystack is selected for Google Pay and card checkout
            without a monthly subscription; transaction fees apply. Hosted checkout source is
            authored with separate default-off wallet reviews. Merchant activation and real Google
            Pay/card payment behavior remain unverified.
          </p>
          <p>
            Multiple project dashboards now have private MQTT connection controls, configurable
            topics and bucket/widget layouts. Each exact layout requires a verified fresh device
            upload before approval and publication. Visitors see approved readings or a waiting,
            offline or unavailable state. Broker credentials stay on the private backend. Native
            installation, isolated runtime credentials, broker permissions and real devices still
            require verification before live use.
          </p>
        </section>
        <section className="foundation-notice" aria-labelledby="pending-title">
          <h2 id="pending-title">Still required before protected access</h2>
          <ul>
            <li>
              Verified Auth, intended-identity invitations, all-staff MFA and bounded private
              sessions.
            </li>
            <li>Tested restricted database operations and current membership/permission checks.</li>
            <li>
              Exactly one permanent owner, established only through the reviewed M1 operator
              procedure after a verified Auth UUID is supplied; none has been supplied or invented
              here.
            </li>
            <li>
              Approved legal/privacy policy, real operational evidence and independently authorized
              hosting.
            </li>
          </ul>
          <p>
            This status page validates private admission without persisting activity or audit
            changes, and publishes no customer data, session records, analytics or payments. No real
            owner has been established by this local work. Configurable request handlers on other
            pages are not evidence of an active or verified service.
          </p>
        </section>
        <Link className="button button-primary" href="/login">
          Back to team sign-in
        </Link>
      </main>
    </>
  );
}
