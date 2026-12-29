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
      <p>
        All active cofounders can author bounded headings, paragraphs and lists, approve an exact
        version, then publish to /terms or /privacy. No arbitrary HTML, staff-document change,
        legal-history revert or acceptance is permitted here.
      </p>
      <p>
        Publication requires genuine organisation review. A reference entered here is not legal
        advice or proof of compliance. Replacement retires the exact current document atomically;
        existing policies referencing it become unavailable until separately reviewed policy work is
        complete. Plan displays tied to retired terms also disappear.
      </p>
      <LegalPortalControl enabled={readLegalRuntimeConfiguration(runtimeEnvironment()) !== null} />
    </main>
  );
}
