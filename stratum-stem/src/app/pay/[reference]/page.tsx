import { runtimeEnvironment } from "@/lib/runtime-environment";
import { notFound } from "next/navigation";
import { OwnedPaymentControl } from "@/components/owned-payment-control";
import { paymentReference } from "@/lib/payment-contract";
import { readAccountRuntimeConfiguration } from "@/lib/account-runtime-configuration";
import { paymentForwardingConfiguration } from "@/lib/payment-forwarding-configuration";
import { checkoutForwardingConfiguration } from "@/lib/checkout-forwarding-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Owned subscription obligation",
  robots: { index: false, follow: false, nocache: true },
};
/** Awaited nonauthorizing reference; no private identity or ledger read occurs during rendering. */
export default async function PayPage({
  params,
  searchParams,
}: {
  params: Promise<{ reference: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const parsed = paymentReference.safeParse((await params).reference);
  if (!parsed.success) notFound();
  const query = await searchParams;
  let enabled = false,
    checkoutEnabled = false,
    reminderEnabled = false;
  try {
    const account = readAccountRuntimeConfiguration(runtimeEnvironment());
    if (account.state === "enabled") {
      try {
        const forwarding = paymentForwardingConfiguration(runtimeEnvironment(), account);
        enabled = true;
        reminderEnabled = forwarding.remindersReviewed;
      } catch {
        /* Independent default-off owned reader. */
      }
      try {
        checkoutForwardingConfiguration(runtimeEnvironment(), account);
        checkoutEnabled = true;
      } catch {
        /* Independent default-off checkout. */
      }
    }
  } catch {
    /* No Auth or ledger read during configuration-only rendering. */
  }
  return (
    <main className="simple-page page-gutter" id="main" tabIndex={-1}>
      <h1>Owned subscription obligation</h1>
      <p>
        A reference is not authorization. Sign in separately and explicitly request your owned
        record. A redirect or this page is never payment evidence.
      </p>
      <a href="/account">Customer account</a>
      {Object.keys(query).length ? (
        <p>
          Query parameters are not accepted for payment amount, status or provider evidence.{" "}
          <a href={`/pay/${parsed.data}`}>Open the canonical owned page</a>.
        </p>
      ) : (
        <OwnedPaymentControl
          enabled={enabled}
          checkoutEnabled={checkoutEnabled}
          googlePayEnabled={
            checkoutEnabled && runtimeEnvironment().ACCOUNT_CHECKOUT_GOOGLE_PAY_REVIEWED === "true"
          }
          reminderEnabled={reminderEnabled}
          reference={parsed.data}
        />
      )}
    </main>
  );
}
