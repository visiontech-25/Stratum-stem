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
    <main id="main" className="simple-page page-gutter policy-page">
      <Brand />
      <section className="login-card" aria-labelledby="policy-title">
        <p className="eyebrow">Staff access</p>
        <h1 id="policy-title">Review staff policies</h1>
        <p>
          Verify your identity to read the current terms and privacy notice. You’ll need a new code
          to confirm your choices.
        </p>
        <StaffPolicyControl enabled={readStaffPolicyConfiguration(runtimeEnvironment()) !== null} />
        <Link className="text-link" href="/mfa">
          Back to verification
        </Link>
      </section>
    </main>
  );
}
