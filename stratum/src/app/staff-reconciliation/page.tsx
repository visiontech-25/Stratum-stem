import { runtimeEnvironment } from "@/lib/runtime-environment";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { StaffReconciliationControl } from "@/components/staff-reconciliation-control";
import { readStaffReconciliationConfiguration } from "@/lib/staff-reconciliation-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Own session reconciliation",
  robots: { index: false, follow: false },
};

/** Pre-admission reconciliation shell only; rendering never reads/revokes/recovers a private session. */
export default function StaffReconciliationPage() {
  return (
    <main id="main" className="simple-page page-gutter">
      <Brand />
      <h1>Reconcile your own session</h1>
      <p>
        A lost, expired, inactive or revoked private handle is not renewable. Explicitly inspect the
        minimal current own native boundary, then revoke that session and request supported local
        Auth sign-out before a genuinely new sign-in.
      </p>
      <StaffReconciliationControl
        enabled={readStaffReconciliationConfiguration(runtimeEnvironment()) !== null}
      />
      <p>
        If you have lost your password, verified email access or authenticator, do not use initial
        enrollment as recovery. Supported recovery must preserve the established Auth UUID and
        permanent membership, revoke old sessions and use genuine operator verification. This page
        exposes no credential/factor reset endpoint.
      </p>
      <p>
        <Link className="text-link" href="/mfa">
          Separate MFA and pre-admission sign-out
        </Link>
      </p>
      <Link className="text-link" href="/login">
        Same-identity sign-in
      </Link>
    </main>
  );
}
