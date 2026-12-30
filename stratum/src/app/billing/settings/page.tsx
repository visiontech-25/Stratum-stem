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
      <h1>M-Pesa Buy Goods &amp; billing</h1>
      <StaffPageNavigation current="/billing/settings" />
      <aside className="setup-note">
        <strong>Verify the Till against your merchant account before approval.</strong>
        <p>
          One cofounder saves the draft, a different non-owner cofounder approves it, and only the
          owner can publish or withdraw it. Existing agreements keep their original details.
        </p>
      </aside>
      <BillingSettingsControl
        enabled={readBillingRuntimeConfiguration(runtimeEnvironment()) !== null}
      />
    </main>
  );
}
