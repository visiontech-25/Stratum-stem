import type { Metadata } from "next";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { StaffMfa } from "@/components/staff-mfa";
import { staffRuntimeAvailable } from "@/lib/staff-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Verify MFA — Stratum admin",
  description:
    "Private staff MFA admission. Configuration does not establish verified access or operational readiness.",
};

/** Shows private MFA admission availability and explains the permanent owner's staff-policy exemption. */
export default function MfaPage() {
  const available = staffRuntimeAvailable();
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" tabIndex={-1} className="simple-page page-gutter">
        <Brand />
        <p className="eyebrow">Private administration · MFA admission</p>
        <h1>
          Verify your <em>authenticator.</em>
        </h1>
        <p>
          Sign-in establishes identity, not staff authority. Private admission additionally requires
          current protected membership, verified TOTP and the server’s policy checks.
        </p>
        <section className="foundation-notice" aria-labelledby="mfa-form-title">
          <h2 id="mfa-form-title">{available ? "Configured MFA request" : "MFA is not enabled"}</h2>
          {available ? (
            <>
              <p className="small-note">
                Configuration prerequisites were accepted. This is not evidence that hosted
                identity, database isolation or revocation has been verified.
              </p>
              <StaffMfa />
            </>
          ) : (
            <>
              <p role="status">
                No Auth, MFA or sign-out request is available in this unconfigured preview. Do not
                enter real credentials.
              </p>
              <Link className="text-link" href="/login">
                Back to sign-in
              </Link>
            </>
          )}
        </section>
        <p className="small-note">
          Choose a currently verified own TOTP authenticator through the explicit protected request.
          Staff other than the permanent owner must acknowledge current terms/privacy separately;
          this screen never creates acceptance. Initial own-factor setup is a separate protected
          workflow; same-identity recovery remains separate. No owner is established by sign-in.
        </p>
        <Link className="text-link" href="/staff-reconciliation">
          Reconcile a lost or stale private handle
        </Link>
        <Link className="text-link" href="/staff-enrollment">
          Initial own authenticator setup
        </Link>
        <Link className="text-link" href="/staff-policy">
          Review and acknowledge current staff policy
        </Link>
      </main>
    </>
  );
}
