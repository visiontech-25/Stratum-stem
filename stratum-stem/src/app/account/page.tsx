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
            <p className="eyebrow">Customer account · Explicit requests</p>
            <h1 id="account-title">Your account, on request.</h1>
            <p>
              Opening or restoring this page does not check your identity or load customer records.
              Use a configured control below to make an explicit request.
            </p>
          </div>
          <DocumentLink className="text-link" href="/">
            ← Back to Stratum Stem
          </DocumentLink>
        </section>
        <section className="login-card" aria-labelledby="account-status-heading">
          <div className="login-card-heading">
            <span className="status-label">Explicit requests · Source unverified</span>
            <h2 id="account-status-heading">Read only when you request it.</h2>
            <p>
              Session, customer and credential workflows have separate configuration prerequisites.
              This source has not completed current-code, hosted-provider or browser verification. A
              session check reports only identity assurance and token expiry; an owned account read
              separately requests a display snapshot.
            </p>
          </div>
          <div className="login-policy">
            <p>
              Customer onboarding submits necessary details and explicit applicable versioned terms
              to a separate idempotent server operation. Authentication alone is not completed
              onboarding; independent reviewed eligibility and an approved policy are still
              required.
            </p>
            <p>
              Privacy notice acknowledgment and contractual acceptance are distinct. Marketing,
              analytics, child-photo and team-publication permissions remain separate, default off
              and withdrawable; this workspace cannot grant child-photo or team-publication
              permission.
            </p>
            <p>
              Signing in never grants staff access, enrollment, payment confirmation or ownership of
              earlier inquiries. Every customer operation independently verifies current identity,
              session denial, ownership and applicable policy. A display snapshot does not authorize
              a later request.
            </p>
            <p>
              For support or data-rights requests, use the owned customer controls below: read the
              current account explicitly, then choose its request form or a separately reviewed
              history control. Opening this page never files a request or links earlier inquiries.
            </p>
            <div className="button-row public-actions">
              <a className="text-link" href="#customer-operations">
                Owned support, permissions and data rights
              </a>
              <DocumentLink className="text-link" href="/login">
                Sign in separately
              </DocumentLink>
              <DocumentLink className="text-link" href="/contact#contact-inquiry">
                Ask without an account
              </DocumentLink>
            </div>
            <nav aria-label="Legal document availability">
              <DocumentLink className="text-link" href="/terms">
                Terms availability
              </DocumentLink>
              <DocumentLink className="text-link" href="/privacy">
                Privacy notice availability
              </DocumentLink>
            </nav>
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
