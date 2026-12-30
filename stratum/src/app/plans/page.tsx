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
        Manage monthly Academy prices in KES. Publish approved versions to Home and Academy.
        Existing agreements keep their original price.
      </p>
      <PlanPortalControl enabled={readPlanRuntimeConfiguration(runtimeEnvironment()) !== null} />
    </main>
  );
}
