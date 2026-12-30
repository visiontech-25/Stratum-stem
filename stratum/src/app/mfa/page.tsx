import type { Metadata } from "next";
import Link from "next/link";
import { DocumentLink } from "@/components/document-link";
import { Brand } from "@/components/brand";
import { StaffMfa } from "@/components/staff-mfa";
import { cookies } from "next/headers";
import { StaffSignOut } from "@/components/staff-sign-out";
import { staffCookieName } from "@/lib/staff-auth-request";
import { readStaffRuntimeConfiguration } from "@/lib/staff-runtime-configuration";
import { runtimeEnvironment } from "@/lib/runtime-environment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Verify your sign-in — Stratum admin",
  description: "Use your authenticator app to finish signing in to your staff workspace.",
};

/** Offers staff verification only when configured. The admission endpoint checks access. */
export default async function MfaPage() {
  let available = false;
  let hasWorkspace = false;
  try {
    const config = readStaffRuntimeConfiguration(runtimeEnvironment());
    if (config.state === "enabled") {
      // Presence only changes the prompt. Neither access nor logout trusts the cookie alone.
      hasWorkspace = (await cookies()).has(staffCookieName(config, "session"));
      available = true;
    }
  } catch {
    // Do not offer any operation when configuration cannot be established.
  }
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" tabIndex={-1} className="simple-page page-gutter mfa-page">
        <Brand />
        <section className="login-card" aria-labelledby="mfa-form-title">
          <div className="login-card-heading">
            <span className="status-label">
              {hasWorkspace ? "Staff sign-in" : "Staff sign-in · Step 2 of 2"}
            </span>
            <h1 id="mfa-form-title">
              {hasWorkspace ? "Check your workspace" : "Verify your sign-in"}
            </h1>
          </div>
          {hasWorkspace ? (
            <>
              <p>
                This browser has a previous admin sign-in. Check it before entering another code.
              </p>
              <DocumentLink className="button button-primary" href="/">
                Open workspace
              </DocumentLink>
              <StaffSignOut />
            </>
          ) : available ? (
            <StaffMfa />
          ) : (
            <>
              <p role="status">Verification is unavailable in this unconfigured preview.</p>
              <Link className="text-link" href="/login">
                Back to sign-in
              </Link>
            </>
          )}
          <details className="login-policy">
            <summary>Need help signing in?</summary>
            <div className="login-policy">
              <p>
                Use the entry for your staff account in your authenticator app. If a code is about
                to expire, wait for the next one.
              </p>
              <a className="text-link" href="/staff-reconciliation">
                Resolve a previous session
              </a>
              <a className="text-link" href="/staff-enrollment">
                Set up an authenticator
              </a>
              <a className="text-link" href="/staff-policy">
                Review staff policies
              </a>
            </div>
          </details>
        </section>
      </main>
    </>
  );
}
