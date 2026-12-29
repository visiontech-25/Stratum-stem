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
    <main id="main" className="simple-page page-gutter">
      <Brand />
      <h1>Set up your first own authenticator</h1>
      <p>
        Only an active protected staff identity or the exact confirmed intended identity of a
        current authorized pending invitation may request initial setup. A freshly issued native
        Auth session and no existing factor/admission history are required. Pending setup creates no
        staff membership or private access.
      </p>
      <StaffEnrollmentControl
        enabled={readStaffEnrollmentConfiguration(runtimeEnvironment()) !== null}
      />
      <p>
        <Link className="text-link" href="/staff-policy">
          Separate current staff policy acknowledgement
        </Link>
      </p>
      <p>
        Invited recipients must reopen their mailed acceptance link after setup. Setup never
        consumes that invitation or records staff terms/privacy.
      </p>
      <Link className="text-link" href="/mfa">
        Return to separate MFA admission
      </Link>
    </main>
  );
}
