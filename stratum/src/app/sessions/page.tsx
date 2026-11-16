import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import type { Metadata } from "next";
import { Brand } from "@/components/brand";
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
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  const available = staffRuntimeAvailable();
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" tabIndex={-1} className="simple-page page-gutter">
        <Brand />
        <StaffPageNavigation current="/sessions" />
        <p className="eyebrow">Private administration · Session controls</p>
        <h1>
          Your private <em>sessions.</em>
        </h1>
        <p>
          This page includes no private session records. Each data request and operation is
          separately authorized on the server; viewing the page does not establish membership.
        </p>
        <section className="foundation-notice" aria-labelledby="sessions-title">
          <h2 id="sessions-title">
            {available ? "Configured session requests" : "Session controls are not enabled"}
          </h2>
          {available ? (
            <>
              <p className="small-note">
                Configuration is not operational verification. Durable private denial and provider
                acknowledgement are reported separately; unknown outcomes are not success.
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
