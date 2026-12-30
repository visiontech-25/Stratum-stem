import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { LegalPortalControl } from "@/components/legal-portal-control";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { readLegalRuntimeConfiguration } from "@/lib/legal-runtime-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Customer legal documents",
  robots: { index: false, follow: false },
};

/** Customer legal editor behind live private admission; document reads and changes authorize separately. */
export default async function LegalPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>Customer legal documents</h1>
      <StaffPageNavigation current="/legal" />
      <p>Draft, approve and publish customer terms and privacy notices.</p>
      <aside className="setup-note">
        <strong>Before replacing a document</strong>
        <p>
          Confirm your organisation’s review. Publishing retires the previous version. Update linked
          policies and plans or they may disappear from the customer site.
        </p>
      </aside>
      <LegalPortalControl enabled={readLegalRuntimeConfiguration(runtimeEnvironment()) !== null} />
    </main>
  );
}
