import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { BillingPortalControl } from "@/components/billing-portal-control";
import {
  billingSheetReviewed,
  billingCompletedRefundReviewed,
  readBillingRuntimeConfiguration,
} from "@/lib/billing-runtime-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Payments and billing", robots: { index: false, follow: false } };
/** Admitted shell only; independent native billing authority supplies explicit purpose-filtered reads and changes. */
export default async function BillingPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>Payments and billing</h1>
      <StaffPageNavigation current="/billing" />
      <p>
        The separately reviewed private payment sheet shows retained agreement, collection and
        refund evidence, full-filter totals and cofounder-recorded cost corrections. The table
        includes private current account names, actual transaction references and recorded/verified
        timestamps, plus a complete-filter Excel-compatible CSV. CSV is a fresh bounded native
        snapshot, not the visible page; protect downloaded files because signing out cannot revoke
        them. Account names are not provider-verified payer names. Recorded cash surplus is not
        audited profit; missing fees, costs, settlements and unsupported refunds remain unknown.
        Date totals use actual collection/refund instants, not agreement prices or the visible page.
      </p>
      <p>
        Safaricom Buy Goods uses reviewed manual account reconciliation. Paystack is the selected
        hosted Google Pay/card gateway; merchant eligibility, live configuration and provider
        operation still require verification. No card details are collected here.
      </p>
      <p>
        Only current cofounders or exact billing staff may read required evidence. Manual
        reconciliation needs actual Till comparison; Paystack period activation binds independently
        verified retained live provider evidence. Both require no staff/customer conflict, current
        eligibility/terms, reviewed nonoverlapping calendar-month boundaries and fresh own TOTP.
        Customer code reporting, including after due, or checkout is not proof. Late activation
        additionally requires the explicit window retained in the original agreement and a fourth
        independent late-policy review; missing history grants none. No owner bypass, reopening,
        inferred no-transfer result or automatic charge. Separate unactivated manual resolution
        preserves closed/rejected history; full-refund authorization needs an explicit original
        rule, and completion needs a different reviewer and actual original-payer refund evidence.
        Neither action sends money. A separate completed-refund record accepts actual full money
        returned for an already verified manual or online payment, including a confirmed agreement.
        The paid history and service period remain separate; net collections use the refund time.
      </p>
      <BillingPortalControl
        enabled={readBillingRuntimeConfiguration(runtimeEnvironment()) !== null}
        sheetEnabled={billingSheetReviewed(runtimeEnvironment())}
        completedRefundEnabled={billingCompletedRefundReviewed(runtimeEnvironment())}
      />
    </main>
  );
}
