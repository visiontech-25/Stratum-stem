import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { InquiryPortalControl } from "@/components/inquiry-portal-control";
import { inquirySendingConfigured } from "@/lib/inquiry-delivery-dispatch";
import { inquiryStaffConfiguration } from "@/server/backend/security/inquiry-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Inquiry inbox", robots: { index: false, follow: false } };

/** Private anonymous-correspondence page; admission precedes JSX and each API rechecks inquiry authority. */
export default async function InquiriesPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>Inquiry inbox</h1>
      <StaffPageNavigation current="/inquiries" />
      <p>
        Read and answer visitors here without an external mailbox. Recipient is fixed to the
        selected inquiry; historical inquiries never become owned by a same-email account.
      </p>
      <p>
        Project briefs, Academy session requests and workshop visit preferences use this same inbox
        and existing storage. Their plain-text headings and requested dates/group sizes are visitor
        input, not approved capacity or availability. Use current status/reply handling; marking
        handled never confirms a booking, payment, enrollment or project scope.
      </p>
      <InquiryPortalControl
        enabled={inquiryStaffConfiguration(runtimeEnvironment()) !== null}
        sendingEnabled={inquirySendingConfigured(runtimeEnvironment())}
        privacyEnabled={runtimeEnvironment().INQUIRY_PRIVACY_OPERATIONS_REVIEWED === "true"}
      />
    </main>
  );
}
