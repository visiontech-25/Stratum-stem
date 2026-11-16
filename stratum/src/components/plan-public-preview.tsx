import { z } from "zod";
import { formatPlanAmount, planRecord } from "@/lib/plan-contract";

/** Local escaped preview of the selected stored version's public fields, excluding its private review pointer.
 * @param plan Validated staff record; may be an unpublished draft, not the separate current public snapshot.
 * @remarks No network, media, public origin, approval or publication. Unsaved inputs are not previewed.
 */
export function PlanPublicPreview({ plan }: { plan: z.infer<typeof planRecord> }) {
  return (
    <section aria-label="Local stored plan preview">
      <h2>Stored-version public fields preview</h2>
      <p>
        Private local preview of stored version {plan.version}, state {plan.state}. This is not
        proof of publication and may differ from the existing public snapshot. Unsaved form edits
        are not included.
      </p>
      <article>
        <h3>{plan.fields.name}</h3>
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
          Kits are not included. This display does not enroll anyone, order hardware or grant
          access.
        </p>
        <h4>Reviewed terms summary</h4>
        <p>{plan.fields.termsSummary}</p>
        <p>
          This is stored version {plan.version}; an actual publish transition creates a new version.
          Customer terms {plan.fields.termsVersion}. Existing agreements retain their own snapshots.
        </p>
        <p>
          Purchase, payment methods and subscription activation are not enabled. Monthly display is
          not a recurring charge mandate.
        </p>
      </article>
      <p>
        Public detail path: /academy/plans/{plan.id}. No public read or cache dispatch was performed
        by this preview.
      </p>
    </section>
  );
}
