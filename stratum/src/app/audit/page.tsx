import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { AuditPortalControl } from "@/components/audit-portal-control";
import { readAuditRuntimeConfiguration } from "@/lib/audit-runtime-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Audit and account overview",
  robots: { index: false, follow: false },
};
/** Admitted shell for redacted events and customer/storage snapshots; each explicit read independently requires current cofounder authority. */
export default async function AuditPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>Audit and account overview</h1>
      <StaffPageNavigation current="/audit" />
      <p>
        Only currently admitted cofounders can read these bounded event summaries. Actor and target
        identities, contacts, review references, raw details and before/after documents are
        excluded. Unknown operations show only other; this page grants no mutation or export
        authority.
      </p>
      <p>
        A separate explicit overview reads retained customer totals, available active/closed service
        counts and PostgreSQL disk sizes. Test records are reported separately. Missing lifecycle
        data is unavailable; these measurements do not establish visits, recent activity or service
        health.
      </p>
      <AuditPortalControl enabled={readAuditRuntimeConfiguration(runtimeEnvironment()) !== null} />
    </main>
  );
}
