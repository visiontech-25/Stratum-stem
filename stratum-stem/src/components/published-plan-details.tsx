import { formatPlanAmount, type PublicPlan } from "@/lib/public-plan-contract";

/** Displays only the scope, integer price and terms of one current published plan.
 * @param plan Validated public snapshot, with no private review pointer or customer agreement.
 * @remarks Escaped disclosures are not course suitability, enrollment, payment authority or a recurring mandate.
 */
export function PublishedPlanDetails({ plan }: { plan: PublicPlan }) {
  return (
    <>
      <p>{plan.fields.description}</p>
      <p>
        <strong>{formatPlanAmount(plan.fields.amountMinor)}</strong> per month
      </p>
      <h4>Included in the reviewed scope</h4>
      <ul>
        {plan.fields.inclusions.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
      <h4>Separate or excluded</h4>
      <ul>
        {plan.fields.exclusions.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
      <p>
        Kits are not included. This plan display does not enroll a student, order hardware or grant
        portal access.
      </p>
      <h4>Reviewed terms summary</h4>
      <p>{plan.fields.termsSummary}</p>
      <p>
        <a href="/terms">Read currently published terms</a>. This summary does not record
        acceptance.
      </p>
      <p className="small-note">
        Published price version {plan.version}; customer terms {plan.fields.termsVersion}. Existing
        agreements keep their own price/terms snapshot.
      </p>
      <p role="status">
        Purchase, payment methods and subscription activation are not enabled. A monthly display
        period is not a recurring charge mandate.
      </p>
    </>
  );
}
