import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { InquiryPortalControl } from "@/components/inquiry-portal-control";
import { inquiryStaffConfiguration } from "@/server/backend/security/inquiry-configuration";
import { BillingPortalControl } from "@/components/billing-portal-control";
import { readBillingRuntimeConfiguration } from "@/lib/billing-runtime-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "System notices", robots: { index: false, follow: false } };

/** Explicit inquiry notices and read-only billing receipt inspection; no aggregate claims, sending or new storage. */
export default async function NoticesPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>System notices</h1>
      <StaffPageNavigation current="/notices" />
      <p>
        New/unhandled inquiries and recorded uncertain deliveries need explicit attention. No staff
        email, desktop or phone push is sent. Other system-event producers are not yet implemented.
      </p>
      <InquiryPortalControl
        enabled={inquiryStaffConfiguration(runtimeEnvironment()) !== null}
        noticesOnly
      />
      <h2>Subscription receipt inspection</h2>
      <p>
        This separate explicit billing read requires current native billing authority. It is a
        bounded payment list, not a complete actionable-notice feed. Select a record to inspect its
        retained receipt state. Queued, attempted unknown and provider accepted do not mean
        destination or inbox delivery. Unknown must not resend.
      </p>
      <BillingPortalControl
        enabled={readBillingRuntimeConfiguration(runtimeEnvironment()) !== null}
        receiptsOnly
      />
      <a href="/billing">Open guarded payment reconciliation</a>
    </main>
  );
}
