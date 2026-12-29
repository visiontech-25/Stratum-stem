import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { BillingSettingsControl } from "@/components/billing-settings-control";
import { readBillingRuntimeConfiguration } from "@/lib/billing-runtime-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Reviewed billing policy",
  robots: { index: false, follow: false },
};
/** Admitted shell only; native current cofounder authority governs every explicit policy read/change. */
export default async function BillingSettingsPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>Reviewed billing policy</h1>
      <StaffPageNavigation current="/billing/settings" />
      <p>
        Fixed policy/method publication affects new agreements only. Current genuine timezone, Till,
        period, refund, late-transfer, preferences and account reviews are required. No provider
        secrets, arbitrary destinations, automatic charge or existing agreement rewrite.
      </p>
      <BillingSettingsControl
        enabled={readBillingRuntimeConfiguration(runtimeEnvironment()) !== null}
      />
    </main>
  );
}
