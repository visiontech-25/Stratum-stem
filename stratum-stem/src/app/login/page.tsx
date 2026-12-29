import { runtimeEnvironment } from "@/lib/runtime-environment";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { Brand } from "@/components/brand";
import { AccountInitiationControl } from "@/components/account-initiation-control";
import { AccountSetupNavigation } from "@/components/account-setup-navigation";
import { AccountDocumentLink } from "@/components/account-document-link";
import { accountInitiationPresentation } from "@/lib/account-initiation-presentation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Sign in — Stratum Stem",
  robots: { index: false, follow: false },
};

/** Availability inspection only: no Auth, cookie, CSRF or identity operation while rendering. */
export default async function LoginPage() {
  const access = accountInitiationPresentation(await headers(), runtimeEnvironment());
  const available = access.state === "ready";
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" className="login-shell page-gutter" tabIndex={-1}>
        <section className="login-intro" aria-labelledby="account-title">
          <Link href="/" prefetch={false} aria-label="Stratum Stem home">
            <Brand />
          </Link>
          <AccountSetupNavigation current="/login" />
          <div className="intro-copy">
            <p className="eyebrow">Your Stratum Stem account</p>
            <h1 id="account-title">
              Your next idea
              <br />
              starts with <em>curiosity.</em>
            </h1>
            <p>
              Sign in to continue to your customer account. You can browse our work and ask a
              question without an account.
            </p>
          </div>
          <div className="access-note">
            <p className="eyebrow">New to Stratum Stem?</p>
            <AccountDocumentLink href="/register">Create an account</AccountDocumentLink>
          </div>
          <Link className="text-link" href="/" prefetch={false}>
            ← Back to Stratum Stem
          </Link>
        </section>
        <section className="login-card" aria-labelledby="sign-in-title">
          <div className="login-card-heading">
            <span className="status-label">
              {available ? "Welcome back" : "Paused pending review"}
            </span>
            <h2 id="sign-in-title">Sign in</h2>
            <p>Enter your email and password, or continue with Google.</p>
          </div>
          <AccountInitiationControl access={access} />
          <div className="admin-access-note">
            <strong>Looking for the Team Admin workspace?</strong>
            <p>
              Team administration runs in a separate private app (<code>stratum</code> on port{" "}
              <code>3001</code> locally, or its own private deployment) and requires MFA.
            </p>
          </div>
          <AccountDocumentLink href="/register">
            Don’t have an account? Create one
          </AccountDocumentLink>
          <AccountDocumentLink href="/forgot-password">
            Forgot your customer password?
          </AccountDocumentLink>
          <section
            id="email-confirmation"
            className="login-policy"
            aria-labelledby="email-confirmation-title"
            tabIndex={-1}
          >
            <h3 id="email-confirmation-title">Confirm your email</h3>
            <p>Follow the link in your confirmation email. You can request another email above.</p>
          </section>
          <div className="login-policy">
            <nav aria-label="Legal document availability">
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
