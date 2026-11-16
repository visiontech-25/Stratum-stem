import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { StaffOAuthCompletion } from "@/components/staff-oauth-completion";
import { staffOAuthContinuationSelector } from "@/lib/staff-oauth-continuation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Complete sign-in — Stratum admin",
  description:
    "Explicit private sign-in continuation. Identity does not grant staff membership or private admission.",
  robots: { index: false, follow: false },
};

/** Read-only rendering: no Auth client, provider request, claim or cookie mutation. */
export default async function OAuthContinuationPage() {
  const cookieStore = await cookies();
  const requestHeaders = await headers();
  const selector = staffOAuthContinuationSelector(cookieStore.getAll(), requestHeaders.get("host"));

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" tabIndex={-1} className="login-shell page-gutter">
        <section className="login-intro" aria-labelledby="continuation-title">
          <Brand />
          <div className="intro-copy">
            <p className="eyebrow">Private administration · Sign-in continuation</p>
            <h1 id="continuation-title">
              Complete sign-in.
              <br />
              <em>Then verify access.</em>
            </h1>
            <p>
              The provider callback only stages a short-lived encrypted handoff. Opening this page
              does not exchange it or create a private session.
            </p>
          </div>
          <div className="access-note">
            <p className="eyebrow">Identity is not membership</p>
            <p>
              An accepted completion still requires current protected membership, multifactor
              authentication and explicit private admission. This flow cannot create an owner or
              bypass those requirements.
            </p>
          </div>
        </section>
        <section className="login-card" aria-labelledby="completion-title">
          <div className="login-card-heading">
            <span className="status-label">
              {selector === null ? "Continuation unavailable" : "Explicit completion"}
            </span>
            <h2 id="completion-title">Google sign-in continuation</h2>
            <p>
              {selector === null
                ? "No usable continuation was found. It may be missing, expired, superseded, incompatible with an existing session, or disabled by configuration. No sign-in result is confirmed."
                : "Submit once to request completion. Configuration and a staged handoff are not evidence of provider success, staff access or operational readiness."}
            </p>
          </div>
          {selector === null ? (
            <div className="staff-form">
              <p className="small-note">
                This page does not clear or repair cookies. If completion was already attempted, do
                not repeat it or assume failure. Check current sign-in and session state.
              </p>
              <div className="staff-actions">
                <Link className="text-link" href="/mfa">
                  Check MFA admission
                </Link>
                <Link className="text-link" href="/login">
                  Team sign-in
                </Link>
              </div>
            </div>
          ) : (
            <StaffOAuthCompletion selector={selector} />
          )}
          <div className="login-policy">
            <p>
              No authorization code, PKCE verifier, flow binding, Auth token or private record is
              projected into this page. The selector alone confers no authority.
            </p>
          </div>
        </section>
      </main>
    </>
  );
}
