import { runtimeEnvironment } from "@/lib/runtime-environment";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { StaffPolicyControl } from "@/components/staff-policy-control";
import { readStaffPolicyConfiguration } from "@/lib/staff-policy-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Staff policy acknowledgement",
  robots: { index: false, follow: false },
};

/** Pre-admission shell only; no staff document, membership, factor or acknowledgement data renders before explicit authorized requests. */
export default function StaffPolicyPage() {
  return (
    <main id="main" className="simple-page page-gutter">
      <Brand />
      <h1>Review current staff policy</h1>
      <p>
        Sign-in is identity only. This separate own-identity workflow requires current protected
        membership, native verified TOTP and revocation checks, but does not require the private
        admission it helps unlock.
      </p>
      <StaffPolicyControl enabled={readStaffPolicyConfiguration(runtimeEnvironment()) !== null} />
      <Link className="text-link" href="/mfa">
        Return to separate MFA admission
      </Link>
    </main>
  );
}
