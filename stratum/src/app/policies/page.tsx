import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { PolicyPortalControl } from "@/components/policy-portal-control";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { readPolicyRuntimeConfiguration } from "@/lib/policy-runtime-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Customer onboarding policy",
  robots: { index: false, follow: false },
};

/** Policy editor behind live private admission; this grants neither policy changes nor customer eligibility. */
export default async function PoliciesPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>Customer onboarding policy</h1>
      <StaffPageNavigation current="/policies" />
      <p>
        Save, approve and publish exact customer-policy versions referencing current customer terms
        and privacy documents. Legal document authoring stays on /legal. Individual eligibility,
        acceptance and optional consent are separate operations, not editable policy fields.
      </p>
      <p>
        This interface supports only the existing reviewed adult-self account flow; choosing parent,
        student or client never bypasses eligibility. A real organisation safeguarding review is
        required, and policy publication neither verifies age nor grants any identity an account.
        New policies do not transfer existing identity eligibility.
      </p>
      <PolicyPortalControl
        enabled={readPolicyRuntimeConfiguration(runtimeEnvironment()) !== null}
      />
    </main>
  );
}
