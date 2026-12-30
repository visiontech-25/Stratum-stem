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
        Choose the current{" "}
        <a className="text-link" href="/legal">
          terms and privacy notice
        </a>
        , then save, approve and publish your onboarding policy.
      </p>
      <p>
        Complete the safeguarding review first. Publishing does not verify a customer’s age or grant
        account access.
      </p>
      <PolicyPortalControl
        enabled={readPolicyRuntimeConfiguration(runtimeEnvironment()) !== null}
      />
    </main>
  );
}
