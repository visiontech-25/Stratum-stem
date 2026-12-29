import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { SupportControl } from "@/components/support-control";
import { readSupportConfiguration } from "@/lib/support-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Private customer support",
  robots: { index: false, follow: false },
};
/** Admitted shell only; report data requires a separate explicit permission-filtered request. */
export default async function SupportPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>Private customer support</h1>
      <StaffPageNavigation current="/support" />
      <p>
        Cofounders share ordinary support authority. Purpose-authorized staff see only unassigned or
        their own assigned reports; editing additionally requires their current editor authority and
        assignment. Every sensitive decision requires fresh own TOTP.
      </p>
      <SupportControl enabled={readSupportConfiguration(runtimeEnvironment()) !== null} />
      <p>
        No customer contact is disclosed by these reads. Replies stay inside the owning customer’s
        account; no email is sent. Resolving a report is not fulfilling an access, correction,
        export or deletion request. Reviewed privacy handling and justified external follow-up are
        separate workflows.
      </p>
    </main>
  );
}
