import { runtimeEnvironment } from "@/lib/runtime-environment";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { AccountDocumentLink } from "@/components/account-document-link";
import { AccountInitiationControl } from "@/components/account-initiation-control";
import { AccountSetupNavigation } from "@/components/account-setup-navigation";
import { TermsScrollBox } from "@/components/terms-scroll-box";
import { accountInitiationPresentation } from "@/lib/account-initiation-presentation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Create an account — Stratum Stem",
  robots: { index: false, follow: false },
};

/** Registration presentation only; page rendering makes no identity, cookie or customer request. */
export default async function RegisterPage() {
  const access = accountInitiationPresentation(await headers(), runtimeEnvironment(), "/register");
  const available = access.state === "ready";
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" className="login-shell page-gutter" tabIndex={-1}>
        <section className="login-intro" aria-labelledby="registration-title">
          <Link href="/" prefetch={false} aria-label="Stratum Stem home">
            <Brand />
          </Link>
          <AccountSetupNavigation current="/register" />
          <div className="intro-copy">
            <p className="eyebrow">Join Stratum Stem</p>
            <h1 id="registration-title">
              Make room for <em>your next idea.</em>
            </h1>
            <p>Create your account with email or continue with Google.</p>
          </div>
          <div className="access-note">
            <p className="eyebrow">Already have an account?</p>
            <AccountDocumentLink href="/login">Sign in to your account</AccountDocumentLink>
          </div>
          <Link className="text-link" href="/" prefetch={false}>
            ← Back to Stratum Stem
          </Link>
        </section>
        <section className="login-card" aria-labelledby="create-account-title">
          <div className="login-card-heading">
            <span className="status-label">{available ? "Get started" : "Sign-in paused"}</span>
            <h2 id="create-account-title">Create an account</h2>
            <p>Enter your details below to get started.</p>
          </div>
          <AccountInitiationControl access={access} mode="signup" />
          <TermsScrollBox compact id="register-terms" />
          <AccountDocumentLink href="/login">Already registered? Sign in</AccountDocumentLink>
          <div className="login-policy">
            <nav aria-label="Legal documents">
              <Link className="text-link" href="/terms" prefetch={false}>
                Terms
              </Link>
              <Link className="text-link" href="/privacy" prefetch={false}>
                Privacy notice
              </Link>
            </nav>
          </div>
        </section>
      </main>
    </>
  );
}
