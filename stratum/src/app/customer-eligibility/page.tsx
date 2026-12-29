import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { CustomerEligibilityControl } from "@/components/customer-eligibility-control";
import { readCustomerEligibilityConfiguration } from "@/lib/customer-eligibility-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Independent customer eligibility review",
  robots: { index: false, follow: false },
};

/** Protected shell only; exact native identity/eligibility is disclosed solely after an explicit independently authorized request. */
export default async function CustomerEligibilityPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>Independent customer eligibility review</h1>
      <StaffPageNavigation current="/customer-eligibility" />
      <p>
        Current admitted cofounders record a genuine reviewed adult’s own-account eligibility
        against their exact existing confirmed Auth UUID. No self-review, child/guardian exception,
        email-only identity, account creation or automatic consent is available.
      </p>
      <CustomerEligibilityControl
        enabled={readCustomerEligibilityConfiguration(runtimeEnvironment()) !== null}
      />
      <p>
        Customer sign-in, onboarding and exact current terms/privacy acknowledgement remain
        separate. A review reference points to authorized private evidence; typing a reference does
        not perform or prove that review. Expiry must follow the actual reviewed decision, not an
        assumed legal schedule.
      </p>
    </main>
  );
}
