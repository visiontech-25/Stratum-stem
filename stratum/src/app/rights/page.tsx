import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { RightsControl } from "@/components/rights-control";
import { readRightsConfiguration } from "@/lib/rights-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Private customer rights triage",
  robots: { index: false, follow: false },
};
/** Admitted shell only; bounded rights data requires a separate current-cofounder request.
 * @returns Protected unavailable state or configuration-only controls; no render-time rights/Auth record disclosure.
 */
export default async function RightsPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  const enabled = readRightsConfiguration(runtimeEnvironment()) !== null;
  const dataPagesEnabled =
    enabled &&
    runtimeEnvironment().RIGHTS_DATA_PAGES_SQL_REVIEWED === "true" &&
    runtimeEnvironment().RIGHTS_DATA_PAGES_REVIEWED === "true" &&
    runtimeEnvironment().RIGHTS_CONTACT_PAYMENT_SQL_REVIEWED === "true" &&
    runtimeEnvironment().RIGHTS_CONTACT_PAYMENT_REVIEWED === "true";
  return (
    <main id="main" className="page-gutter">
      <h1>Private customer rights review</h1>
      <StaffPageNavigation current="/rights" />
      <p>
        Current admitted cofounders may read bounded requests, assign a currently active cofounder,
        retain genuine reviewed due/reference decisions or decline after review. Every sensitive
        command requires fresh own exact-command TOTP; assignment does not grant membership or
        access.
      </p>
      <RightsControl
        enabled={enabled}
        correctionEnabled={enabled && runtimeEnvironment().RIGHTS_CORRECTION_REVIEWED === "true"}
        dataPagesEnabled={dataPagesEnabled}
        retentionEnabled={enabled && runtimeEnvironment().RIGHTS_RETENTION_REVIEWED === "true"}
        supportRedactionEnabled={
          enabled && runtimeEnvironment().RIGHTS_SUPPORT_REDACTION_REVIEWED === "true"
        }
        accountReleaseEnabled={
          dataPagesEnabled && runtimeEnvironment().RIGHTS_ACCOUNT_RELEASE_REVIEWED === "true"
        }
      />
      <p>
        Separately reviewed support redaction replaces one resolved non-billing report’s message and
        all its reply text atomically, retaining immutable digest evidence and freezing further
        report changes. It requires due reviewed retention, no blocking recorded hold/retention
        across the customer’s deletion requests, genuine lawful-exception review, exact
        request/policy/report versions and fresh own TOTP. Larger histories above 200 rows remain
        denied. Auth, customer profile, legal/consent, rights text, billing, provider and backup
        records remain outside this operation; the deletion request stays reviewing.
      </p>
      <p>
        Separately reviewed deletion retention/hold decisions retain immutable policy history.
        Setting a retention date never releases a hold; releasing a hold needs its own genuine
        review and fresh exact-command TOTP. No schedule is inferred and these decisions do not
        redact data or complete a deletion request.
      </p>
      <p>
        Separately reviewed access/export pages disclose one fixed same-customer scope at a time
        with fresh own command-bound TOTP. New disclosures retain the exact immutable native page;
        older digest-only evidence is never reconstructed. A separate exact-page lawful release
        makes that snapshot available only in the native owner&apos;s account, with a reviewed
        scope/exception notice and no email or reading acknowledgement. Added0056 scopes include one
        stored email/phone snapshot and bounded customer-safe agreement pages through the existing
        payment projection. Stored contacts are not fresh verification or delivery authority;
        private staff/Auth, provider transaction identifiers/codes and billing reviews remain
        excluded. Separate contact/payment SQL and privacy/procedure reviews are required for
        capture, release and owned delivery. Neither operation completes the request or covers all
        financial/external records; complete inventory, lawful exceptions and snapshot retention
        remain separate requirements.
      </p>
      <p>
        A reviewing correction request may disclose only its current display name/company/account
        type and profile version. Separately reviewed correction changes only display name/company
        and completes that request with an immutable receipt in the same acknowledged transaction;
        Auth UUID/email, phone, account type, membership and legal/consent/payment evidence are
        unchanged. No status-only completion, whole-account export fulfillment, whole-account
        anonymization/deletion, email or provider action exists here. A reviewed due instant is not
        an inferred statutory deadline. Legacy completed status without a correction receipt remains
        retained state, not independent fulfillment proof.
      </p>
    </main>
  );
}
