import { runtimeEnvironment } from "@/lib/runtime-environment";
import { DocumentLink } from "@/components/document-link";
import type { Metadata } from "next";
import { Brand } from "@/components/brand";
import { AccountWorkspace } from "@/components/account-workspace";
import { AccountSetupNavigation } from "@/components/account-setup-navigation";
import { readAccountRuntimeConfiguration } from "@/lib/account-runtime-configuration";
import { customerForwardingConfiguration } from "@/lib/customer-forwarding-configuration";
import { accountCredentialConfiguration } from "@/lib/account-credential-configuration";
import { OwnedPaymentControl } from "@/components/owned-payment-control";
import { paymentForwardingConfiguration } from "@/lib/payment-forwarding-configuration";
import { checkoutForwardingConfiguration } from "@/lib/checkout-forwarding-configuration";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata: Metadata = {
  title: "Customer account",
  robots: { index: false, follow: false, nocache: true },
};

/** Configuration-only rendering: no Auth cookies, identity refresh or customer records are read. */
export default function AccountPage() {
  let sessionOperationsEnabled = false;
  let customerOperationsEnabled = false;
  let credentialOperationsEnabled = false;
  let paymentOperationsEnabled = false;
  let reminderOperationsEnabled = false;
  let checkoutOperationsEnabled = false;
  try {
    const account = readAccountRuntimeConfiguration(runtimeEnvironment());
    if (account.state === "enabled") {
      sessionOperationsEnabled = true;
      try {
        customerForwardingConfiguration(runtimeEnvironment(), account);
        customerOperationsEnabled = true;
      } catch {
        /* Customer prerequisites do not disable otherwise configured session controls. */
      }
      try {
        const forwarding = paymentForwardingConfiguration(runtimeEnvironment(), account);
        paymentOperationsEnabled = true;
        reminderOperationsEnabled = forwarding.remindersReviewed;
      } catch {
        /* Owned payment configuration is separate from account/session authority. */
      }
      try {
        checkoutForwardingConfiguration(runtimeEnvironment(), account);
        checkoutOperationsEnabled = true;
      } catch {
        /* Checkout prerequisites never enable the owned reader or another payment method. */
      }
      try {
        accountCredentialConfiguration(runtimeEnvironment(), account);
        credentialOperationsEnabled = true;
      } catch {
        /* Credential prerequisites do not authorize or disable unrelated workflows. */
      }
    }
  } catch {
    /* Fail closed without exposing configuration fields or querying identity. */
  }
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" className="login-shell page-gutter" tabIndex={-1}>
        <section className="login-intro" aria-labelledby="account-title">
          <DocumentLink href="/" aria-label="Stratum Stem home">
            <Brand />
          </DocumentLink>
          <AccountSetupNavigation current="/account" />
          <div className="intro-copy">
            <p className="eyebrow">Customer account</p>
            <h1 id="account-title">Your account dashboard.</h1>
            <p>
              Manage your session, profile, billing, support requests, and privacy preferences in
              one place. Nothing loads automatically until you ask.
            </p>
          </div>
          <DocumentLink className="text-link" href="/">
            ← Back to Stratum Stem
          </DocumentLink>
        </section>
        <section className="login-card account-dashboard-card" aria-labelledby="account-status-heading">
          <div className="login-card-heading">
            <span className="status-label">
              {sessionOperationsEnabled ? "Connected" : "Paused pending review"}
            </span>
            <h2 id="account-status-heading">Account &amp; controls</h2>
            <p>
              Choose a section below to check your active session, update details, review payments,
              or manage privacy permissions.
            </p>
          </div>
          <div className="account-quick-grid" aria-label="Account quick links">
            <a className="account-quick-tile" href="#customer-operations">
              <strong>Profile &amp; support</strong>
              <span>Onboarding, permissions, and data-rights requests</span>
            </a>
            <DocumentLink className="account-quick-tile" href="/academy/plans">
              <strong>Plans &amp; billing</strong>
              <span>Browse published Academy plans and fees</span>
            </DocumentLink>
            <DocumentLink className="account-quick-tile" href="/contact#contact-inquiry">
              <strong>Direct inquiry</strong>
              <span>Send a question without needing an account</span>
            </DocumentLink>
          </div>
          <div className="login-policy">
            <p>
              Optional marketing, analytics, and youth media permissions remain separate, off by
              default, and revocable at any time. Signing in never grants staff access or
              automatically enrolls you in a course.
            </p>
            <div className="button-row public-actions">
              <DocumentLink className="text-link" href="/login">
                Sign in
              </DocumentLink>
              <DocumentLink className="text-link" href="/terms">
                Terms
              </DocumentLink>
              <DocumentLink className="text-link" href="/privacy">
                Privacy notice
              </DocumentLink>
            </div>
          </div>
          <OwnedPaymentControl
            enabled={paymentOperationsEnabled}
            checkoutEnabled={checkoutOperationsEnabled}
            googlePayEnabled={
              checkoutOperationsEnabled &&
              runtimeEnvironment().ACCOUNT_CHECKOUT_GOOGLE_PAY_REVIEWED === "true"
            }
            reminderEnabled={reminderOperationsEnabled}
          />
          <AccountWorkspace
            sessionEnabled={sessionOperationsEnabled}
            customerEnabled={customerOperationsEnabled}
            credentialEnabled={credentialOperationsEnabled}
            customerHistoryEnabled={
              customerOperationsEnabled &&
              runtimeEnvironment().ACCOUNT_CUSTOMER_HISTORY_REVIEWED === "true"
            }
            customerSupportEnabled={
              customerOperationsEnabled &&
              runtimeEnvironment().ACCOUNT_CUSTOMER_SUPPORT_THREAD_REVIEWED === "true"
            }
            customerRightsHistoryEnabled={
              customerOperationsEnabled &&
              runtimeEnvironment().ACCOUNT_CUSTOMER_HISTORY_REVIEWED === "true" &&
              runtimeEnvironment().ACCOUNT_CUSTOMER_RIGHTS_HISTORY_REVIEWED === "true"
            }
            customerRightsDeliveryEnabled={
              customerOperationsEnabled &&
              runtimeEnvironment().ACCOUNT_CUSTOMER_RIGHTS_DELIVERY_REVIEWED === "true"
            }
            customerServiceClosureEnabled={
              customerOperationsEnabled &&
              runtimeEnvironment().ACCOUNT_CUSTOMER_SERVICE_CLOSURE_REVIEWED === "true"
            }
          />
        </section>
      </main>
    </>
  );
}
