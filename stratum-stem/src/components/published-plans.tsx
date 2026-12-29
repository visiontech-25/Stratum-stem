import type { PublicPlanResult } from "@/lib/public-plan-contract";
import { PublishedPlanDetails } from "@/components/published-plan-details";

/** Published price display only; never checkout, subscription activation or provider-method assertion.
 * @param result Fixed published projection; disabled/unavailable must not be confused with empty plans.
 * @remarks Escaped text/disclosures and integer KES formatting; kits and all Later effects are excluded.
 */
export function PublishedPlans({ result }: { result: PublicPlanResult }) {
  if (result.state === "disabled")
    return (
      <p className="inline-status" role="status">
        Plan publication is not enabled. Prices are unconfirmed; checkout and subscriptions are
        unavailable.
      </p>
    );
  if (result.state === "unavailable")
    return (
      <p className="inline-status" role="status">
        The published pricing feed is unavailable. This does not establish that no plans exist.
      </p>
    );
  if (!result.plans.length)
    return (
      <p className="inline-status" role="status">
        No approved plans with current customer terms are published. No price or payment method is
        invented.
      </p>
    );
  return (
    <div className="tile-grid tile-grid-3">
      {result.plans.map((plan) => (
        <article className="tile" key={plan.publicId}>
          <h3>
            <a href={`/academy/plans/${plan.publicId}`}>{plan.fields.name}</a>
          </h3>
          <PublishedPlanDetails plan={plan} />
        </article>
      ))}
    </div>
  );
}
