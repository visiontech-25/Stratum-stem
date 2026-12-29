import { runtimeEnvironment } from "@/lib/runtime-environment";
import { DocumentLink } from "@/components/document-link";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { Brand } from "@/components/brand";
import { AccountInitiationControl } from "@/components/account-initiation-control";
import { accountInitiationPresentation } from "@/lib/account-initiation-presentation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Customer password recovery",
  robots: { index: false, follow: false },
};

/** Renders configuration-only recovery initiation. No cookie, identity or provider work on reads. */
export default async function ForgotPasswordPage() {
  const access = accountInitiationPresentation(
    await headers(),
    runtimeEnvironment(),
    "/forgot-password",
  );
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" className="login-shell page-gutter" tabIndex={-1}>
        <section className="login-intro" aria-labelledby="recovery-title">
          <DocumentLink href="/" aria-label="Stratum Stem home">
            <Brand />
          </DocumentLink>
          <div className="intro-copy">
            <p className="eyebrow">Customer identity recovery</p>
            <h1 id="recovery-title">Recover your customer password</h1>
            <p>
              Request a recovery email explicitly, then use its newest link in this browser.
              Delivery and account access are not confirmed by an email request.
            </p>
          </div>
          <DocumentLink className="text-link" href="/login">
            Back to identity sign-in
          </DocumentLink>
        </section>
        <section className="login-card" aria-labelledby="recovery-request-title">
          <h2 id="recovery-request-title">Request a recovery email</h2>
          <p>
            This customer surface cannot remove MFA, recover private staff access, replace the
            permanent owner or merge accounts by email.
          </p>
          <AccountInitiationControl access={access} recoveryOnly />
          <p className="notice-footnote">
            The request is generic regardless of provider acceptance. A working email link does not
            bypass SQL eligibility or session-denial protections. Configuration and source are not
            hosted verification.
          </p>
        </section>
      </main>
    </>
  );
}
