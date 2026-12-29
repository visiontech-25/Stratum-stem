import { runtimeEnvironment } from "@/lib/runtime-environment";
import { DocumentLink } from "@/components/document-link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicPageShell } from "@/components/public-page-shell";
import { LandingSection } from "@/components/landing-section";
import { PublishedPlans } from "@/components/published-plans";
import { PublishedPlanDetails } from "@/components/published-plan-details";
import { publicPlan } from "@/lib/public-plan-contract";
import { readPublishedPlans } from "@/lib/public-plan-reader";
import { OwnedPaymentControl } from "@/components/owned-payment-control";
import { readAccountRuntimeConfiguration } from "@/lib/account-runtime-configuration";
import { paymentForwardingConfiguration } from "@/lib/payment-forwarding-configuration";
import { checkoutForwardingConfiguration } from "@/lib/checkout-forwarding-configuration";
import { paymentReference } from "@/lib/payment-contract";

export const metadata: Metadata = { title: "Academy plan details" };
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Resolves a public UUID only against the existing current published plan feed.
 * @param params Awaited route identifier; malformed IDs never initiate a plan read.
 * @remarks Missing/withdrawn publication uses scoped not-found UI; streamed HTTP status depends on Next.
 * An unavailable/disabled feed is not proof of absence and renders its actual state.
 * No retained draft, agreement or payment is exposed.
 */
export default async function AcademyPlanPage({
  params,
  searchParams,
}: {
  params: Promise<{ publicId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { publicId } = await params;
  if (!publicPlan.shape.publicId.safeParse(publicId).success) notFound();
  const query = await searchParams;
  const renewal =
    Object.keys(query).length === 1 && typeof query.renew === "string"
      ? paymentReference.safeParse(query.renew)
      : null;
  const invalidQuery = Object.keys(query).length > 0 && !renewal?.success;
  const renewalReference = renewal?.success ? renewal.data : null;
  const result = await readPublishedPlans();
  const plan =
    result.state === "published" ? result.plans.find((item) => item.publicId === publicId) : null;
  if (result.state === "published" && !plan) notFound();
  let paymentEnabled = false,
    checkoutEnabled = false,
    reminderEnabled = false;
  try {
    const account = readAccountRuntimeConfiguration(runtimeEnvironment());
    if (account.state === "enabled") {
      try {
        const forwarding = paymentForwardingConfiguration(runtimeEnvironment(), account);
        paymentEnabled = true;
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
    /* Publication never enables a payment method or private account read. */
  }
  return (
    <PublicPageShell
      current={`/academy/plans/${publicId}`}
      eyebrow="Current published snapshot"
      title={plan?.fields.name ?? "Plan details unavailable"}
      description="Plan scope and price are separate from actual class suitability, availability, enrollment and payment. This is not an existing customer agreement."
    >
      <LandingSection
        id="plan-information"
        eyebrow="Read before committing"
        title="Scope, exclusions and terms"
        description="Only the current published projection is shown; an old link does not preserve a withdrawn offer."
      >
        {plan ? <PublishedPlanDetails plan={plan} /> : <PublishedPlans result={result} />}
        <div className="button-row public-actions">
          <DocumentLink className="button button-outline" href="/academy/plans">
            All published plans
          </DocumentLink>
          <DocumentLink
            className="text-link"
            href={
              plan ? `/academy/book?plan=${plan.publicId}&version=${plan.version}` : "/academy/book"
            }
          >
            {plan ? "Discuss this published plan" : "Discuss an Academy session"}
          </DocumentLink>
        </div>
        {invalidQuery ? (
          <p>
            Unsupported renewal selection. No payment control is available from this query.{" "}
            <DocumentLink href={`/academy/plans/${publicId}`}>
              Read the canonical current plan
            </DocumentLink>
            .
          </p>
        ) : (
          plan && (
            <OwnedPaymentControl
              enabled={paymentEnabled}
              checkoutEnabled={checkoutEnabled}
              googlePayEnabled={
                checkoutEnabled &&
                runtimeEnvironment().ACCOUNT_CHECKOUT_GOOGLE_PAY_REVIEWED === "true"
              }
              reminderEnabled={reminderEnabled}
              renewalReference={renewalReference}
              plan={{ id: plan.publicId, version: plan.version }}
            />
          )
        )}
        <p>
          When asking about a plan, include its name and published version. A request does not
          accept these terms, agree a price or reserve a place.
        </p>
      </LandingSection>
    </PublicPageShell>
  );
}
