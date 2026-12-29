import { runtimeEnvironment } from "@/lib/runtime-environment";
import Link from "next/link";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { LegalPortalControl } from "@/components/legal-portal-control";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { readStaffLegalConfiguration } from "@/lib/staff-legal-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Staff legal documents", robots: { index: false, follow: false } };

/** Staff legal editor after live private admission; no draft/body/identity data appears before separately authorized requests. */
export default async function StaffLegalPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>Staff legal documents</h1>
      <StaffPageNavigation current="/staff-legal" />
      <p>
        Current admitted cofounders may draft, approve and replace exact reviewed staff
        terms/privacy versions. Genuine reviewed wording is required; a typed reference is not
        approval or legal advice. Customer legal publication uses a separate capability.
      </p>
      <p>
        Publication retires the exact prior staff document. Existing acceptance remains immutable
        but no longer satisfies current admission, including for the publisher. No staff
        acknowledgement or replacement handle is created automatically.
      </p>
      <Link className="text-link" href="/staff-policy">
        Use separate own-identity policy acknowledgement after replacement
      </Link>
      <LegalPortalControl
        enabled={readStaffLegalConfiguration(runtimeEnvironment()) !== null}
        audience="staff"
      />
      <p>
        First owner/bootstrap policy is an operator-reviewed prerequisite. This editor cannot
        establish an owner or replace the bootstrap ceremony.
      </p>
    </main>
  );
}
