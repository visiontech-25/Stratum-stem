import { runtimeEnvironment } from "@/lib/runtime-environment";
import { DocumentLink } from "@/components/document-link";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { Brand } from "@/components/brand";
import { AccountRecoveryControl } from "@/components/account-recovery-control";
import { accountRecoveryPresentation } from "@/lib/account-recovery-presentation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Complete customer recovery",
  robots: { index: false, follow: false },
};

/** Renders an explicit completion form without reading or exchanging the sealed Auth handoff. */
export default async function ResetPasswordPage() {
  const enabled = accountRecoveryPresentation(await headers(), runtimeEnvironment());
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" className="login-shell page-gutter" tabIndex={-1}>
        <section className="login-intro" aria-labelledby="reset-title">
          <DocumentLink href="/" aria-label="Stratum Stem home">
            <Brand />
          </DocumentLink>
          <div className="intro-copy">
            <p className="eyebrow">Explicit customer recovery completion</p>
            <h1 id="reset-title">Choose a new password</h1>
            <p>
              The protected email handoff remains server-owned. No code, token, identity or email
              address is read into this page.
            </p>
          </div>
          <DocumentLink className="text-link" href="/login">
            Back to identity sign-in
          </DocumentLink>
        </section>
        <section className="login-card" aria-labelledby="reset-form-title">
          <h2 id="reset-form-title">One password recovery attempt</h2>
          <AccountRecoveryControl enabled={enabled} />
        </section>
      </main>
    </>
  );
}
