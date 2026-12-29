import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import type { Metadata } from "next";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import Link from "next/link";
import { StaffSessions } from "@/components/staff-sessions";
import { staffRuntimeAvailable } from "@/lib/staff-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Private sessions — Stratum admin",
  description:
    "Private session controls. Session data is loaded only by an independently authorized POST, never by rendering this page.",
};

/** Session controls behind live private admission; session history is never published during render. */
export default async function SessionsPage() {
  let self = { email: "", displayName: "" };
  if (
    !(await requireStaffPageAdmission((user) => {
      self = user;
    }))
  )
    return <StaffPageUnavailable />;
  const available = staffRuntimeAvailable();
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" tabIndex={-1} className="simple-page page-gutter">
        <StaffPageNavigation current="/sessions" />
        <h1>My account</h1>
        <section className="staff-identity">
          <div>
            <h2>
              <bdi>{self.displayName || self.email}</bdi>
            </h2>
            <p>
              {self.displayName && (
                <>
                  <bdi>{self.email}</bdi> ·{" "}
                </>
              )}
              Staff access · MFA verified
            </p>
          </div>
          <a className="text-link" href="/profile">
            My public profile
          </a>
        </section>
        <section aria-labelledby="sessions-title">
          <h2 id="sessions-title">
            {available ? "Private sessions" : "Session controls are not enabled"}
          </h2>
          {available ? (
            <>
              <p className="small-note">
                Load your sessions to review access or sign out. No session history is loaded
                automatically.
              </p>
              <StaffSessions />
            </>
          ) : (
            <>
              <p role="status">
                No session lookup, logout or revocation request is available in this unconfigured
                preview.
              </p>
              <div className="staff-actions">
                <Link className="text-link" href="/login">
                  Sign-in
                </Link>
                <Link className="text-link" href="/setup">
                  Implementation status
                </Link>
              </div>
            </>
          )}
        </section>
      </main>
    </>
  );
}
