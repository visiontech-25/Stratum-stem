import { runtimeEnvironment } from "@/lib/runtime-environment";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { StaffEnrollmentControl } from "@/components/staff-enrollment-control";
import { readStaffEnrollmentConfiguration } from "@/lib/staff-enrollment-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Initial own authenticator setup",
  robots: { index: false, follow: false },
};

/** Pre-admission shell only; initial membership/factor eligibility and setup are never fetched during rendering. */
export default function StaffEnrollmentPage() {
  return (
    <main id="main" className="simple-page page-gutter policy-page">
      <Brand />
      <section className="login-card">
        <p className="eyebrow">Staff access</p>
        <h1>Set up your authenticator</h1>
        <p>
          Use this page for first-time setup only. Sign in with the account that received your staff
          invitation.
        </p>
        <StaffEnrollmentControl
          enabled={readStaffEnrollmentConfiguration(runtimeEnvironment()) !== null}
        />
        <p className="small-note">
          If you were invited, reopen the link in your invitation email after setup.
        </p>
        <Link className="text-link" href="/staff-policy">
          Review staff policies
        </Link>
        <Link className="text-link" href="/mfa">
          Back to verification
        </Link>
      </section>
    </main>
  );
}
