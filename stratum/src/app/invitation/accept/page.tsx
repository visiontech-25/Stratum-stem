import { runtimeEnvironment } from "@/lib/runtime-environment";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { InvitationAcceptanceControl } from "@/components/invitation-acceptance-control";
import { readInvitationAcceptanceConfiguration } from "@/lib/invitation-acceptance-configuration";
import { readStaffEnrollmentConfiguration } from "@/lib/staff-enrollment-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Accept your staff invitation",
  robots: { index: false, follow: false },
};
/** Pre-membership shell only: no token, Auth, documents or private data are requested during server rendering. */
export default function InvitationAcceptancePage() {
  return (
    <main id="main" className="simple-page page-gutter">
      <Brand />
      <h1>Review your staff invitation</h1>
      <p>
        Sign in to the exact existing confirmed identity invited by your team, then reopen the
        mailed link. Email matching alone cannot grant membership. The link stays out of query
        strings and is removed from the address bar when this control mounts.
      </p>
      <p>
        <Link className="text-link" href="/login">
          Separate team sign-in
        </Link>
      </p>
      <InvitationAcceptanceControl
        enabled={readInvitationAcceptanceConfiguration(runtimeEnvironment()) !== null}
        enrollmentEnabled={readStaffEnrollmentConfiguration(runtimeEnvironment()) !== null}
      />
      <p>
        Acceptance records the displayed current staff terms/privacy and proposed native access
        atomically. It does not create optional consent, replace your Auth identity, delete customer
        history or issue a private handle.
      </p>
      <Link className="text-link" href="/mfa">
        Separate private MFA admission after acknowledged acceptance
      </Link>
    </main>
  );
}
