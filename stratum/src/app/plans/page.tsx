import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { PlanPortalControl } from "@/components/plan-portal-control";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { readPlanRuntimeConfiguration } from "@/lib/plan-runtime-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Plans and pricing", robots: { index: false, follow: false } };

/** Plans editor behind live private admission; no render-time price projection or provider work. */
export default async function PlansPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>Plans and pricing</h1>
      <StaffPageNavigation current="/plans" />
      <p>
        Save, approve, publish and withdraw exact Academy monthly plan versions. Fixed destination:
        home pricing, Academy and /academy/plans with public-ID detail pages. Payment settings and
        private subscription/payment ledgers are separate workflows.
      </p>
      <p>
        All active cofounders share ordinary pricing authority; other staff require exact billing
        permission. Existing customer agreements retain their own immutable terms and prices. No
        provider account, recurrence or checkout is activated here.
      </p>
      <PlanPortalControl enabled={readPlanRuntimeConfiguration(runtimeEnvironment()) !== null} />
    </main>
  );
}
