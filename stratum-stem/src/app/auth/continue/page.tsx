import { runtimeEnvironment } from "@/lib/runtime-environment";
import { DocumentLink } from "@/components/document-link";
import type { Metadata } from "next";
import { Brand } from "@/components/brand";
import { AccountSetupNavigation } from "@/components/account-setup-navigation";
import { AccountContinuation } from "@/components/account-continuation";
import { readAccountRuntimeConfiguration } from "@/lib/account-runtime-configuration";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata: Metadata = {
  title: "Continue account sign-in",
  robots: { index: false, follow: false, nocache: true },
};

export default function AccountContinuationPage() {
  let enabled = false;
  try {
    enabled = readAccountRuntimeConfiguration(runtimeEnvironment()).state === "enabled";
  } catch {
    /* Fail closed without rendering configuration values. */
  }
  // No searchParams, Auth code, flow ID, binding, token or HttpOnly cookie enters page/client props.
  // Page rendering never exchanges, refreshes, loads customer data or grants any authority.
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" className="login-shell page-gutter" tabIndex={-1}>
        <section className="login-intro" aria-labelledby="continue-title">
          <DocumentLink href="/" aria-label="Stratum Stem home">
            <Brand />
          </DocumentLink>
          <AccountSetupNavigation current="/auth/continue" />
          <div className="intro-copy">
            <p className="eyebrow">Customer identity · Local preview</p>
            <h1 id="continue-title">Continue in the browser where you started.</h1>
            <p>
              Returning from a provider or confirmation email does not automatically sign you in.
              This page contains no Auth code or customer details.
            </p>
          </div>
          <DocumentLink className="text-link" href="/">
            ← Back to Stratum Stem
          </DocumentLink>
        </section>
        <section className="login-card" aria-labelledby="continuation-heading">
          <div className="login-card-heading">
            <span className="status-label">
              {enabled ? "Unverified workflow source" : "Setup only"}
            </span>
            <h2 id="continuation-heading">Account continuation</h2>
            <p>
              The explicit continuation control is authored. Current-code, hosted Auth and browser
              verification remain outstanding; login and onboarding are not enabled by this page.
            </p>
          </div>
          <AccountContinuation enabled={enabled} />
          <div className="login-policy">
            <p>
              Versioned terms and required customer details belong to a separate server-verified
              onboarding operation. Optional consent stays independent and default off.
            </p>
          </div>
        </section>
      </main>
    </>
  );
}
