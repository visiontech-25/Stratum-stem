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
      <h1>Help with a previous sign-in</h1>
      {readStaffReconciliationConfiguration(runtimeEnvironment()) ? (
        <>
          <p>
            Check your current admin sign-in before ending it. You’ll need to sign in again
            afterwards.
          </p>
          <StaffReconciliationControl enabled />
        </>
      ) : (
        <p role="status">
          Session recovery is unavailable here. Try signing out on the verification page first. If
          sign-out can’t be confirmed, use a new private window to sign in, then review My sessions.
          A private window won’t sign you out of the original browser.
        </p>
      )}
      <p>
        <a className="text-link" href="/mfa">
          Check sign-in or sign out
        </a>
      </p>
      <Link className="text-link" href="/login">
        Back to sign-in
      </Link>
    </main>
  );
}
