import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Demonstration acceptance template",
  robots: { index: false, follow: false },
};

/** Blank controlled-record template behind current private staff admission.
 * @returns Printable scope, observed-result and adult-confirmation fields; unavailable/redirect on failed admission.
 * No customer record is read, evidence stored, acceptance granted or hardware operated by this page.
 * Completed copies require the organisation's approved private custody and retention procedure.
 */
export default async function DemonstrationAcceptancePage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="simple-page page-gutter demonstration-template">
      <div className="template-navigation">
        <StaffPageNavigation current="/demonstrations/acceptance" />
      </div>
      <h1>Demonstration acceptance record</h1>
      <p>Template DEMO-ACCEPTANCE-1 · 2026-11-13 · Draft pending organisation review</p>
      <p>
        This is a blank template, not evidence of a completed or safe demonstration. Use your
        browser’s Print command to print it or save a blank PDF. This page does not save entered
        information.
      </p>
      <section aria-labelledby="acceptance-review">
        <h2 id="acceptance-review">Before using this record</h2>
        <p>
          An authorised reviewer must approve this template for the actual activity, safety
          arrangements, participant needs and private record custody. Record the review reference
          below. Do not proceed without an agreed scope, a supervising operator and an accessible
          stop procedure.
        </p>
        <p>
          Keep completed records in the approved restricted location with its retention date and
          responsible custodian. Do not publish signatures, contacts, child information, private
          designs or credentials. Refer to separate safeguarding/guardian records by approved
          reference only.
        </p>
        <dl className="template-fields">
          <div>
            <dt>Template approval reference and reviewer</dt>
            <dd className="template-blank">To be completed</dd>
          </div>
          <div>
            <dt>Private record reference / related inquiry reference</dt>
            <dd className="template-blank">To be completed</dd>
          </div>
          <div>
            <dt>Custodian, approved storage reference and retention review date</dt>
            <dd className="template-blank">To be completed</dd>
          </div>
        </dl>
      </section>
      <section aria-labelledby="acceptance-scope">
        <h2 id="acceptance-scope">1. Agreed demonstration</h2>
        <dl className="template-fields">
          <div>
            <dt>Date, start/end time and timezone</dt>
            <dd className="template-blank">To be completed</dd>
          </div>
          <div>
            <dt>Supervising operator and adult client/representative</dt>
            <dd className="template-blank">To be completed</dd>
          </div>
          <div>
            <dt>Type: simulation, supervised real hardware, or recorded demonstration</dt>
            <dd className="template-blank">Select one; do not leave ambiguous</dd>
          </div>
          <div>
            <dt>Equipment/model and firmware/project revision actually demonstrated</dt>
            <dd className="template-blank">
              To be completed; a mutable link alone is not a revision
            </dd>
          </div>
          <div>
            <dt>Agreed scope, environment and operating limits</dt>
            <dd className="template-blank template-long">To be completed</dd>
          </div>
          <div>
            <dt>
              Activity safety review, stop procedure and relevant supervision/guardian references
            </dt>
            <dd className="template-blank template-long">To be completed before starting</dd>
          </div>
        </dl>
      </section>
      <section aria-labelledby="acceptance-results">
        <h2 id="acceptance-results">2. Actual results</h2>
        <p>
          Use one copy of this section per agreed check. Record failure or “not run” when
          appropriate. Never fill expected values into observed results without observation.
        </p>
        <dl className="template-fields">
          <div>
            <dt>Check / agreed acceptance criterion</dt>
            <dd className="template-blank template-long">To be completed</dd>
          </div>
          <div>
            <dt>Expected result, units and permitted tolerance</dt>
            <dd className="template-blank template-long">To be completed before the check</dd>
          </div>
          <div>
            <dt>Observed result, units, observation time and evidence reference</dt>
            <dd className="template-blank template-long">To be completed after observation</dd>
          </div>
          <div>
            <dt>Outcome: pass, fail, or not run — with reason</dt>
            <dd className="template-blank">No result recorded</dd>
          </div>
          <div>
            <dt>Limitations, deviations, unresolved issues and agreed follow-up</dt>
            <dd className="template-blank template-long">
              To be completed, including any simulation limitations
            </dd>
          </div>
        </dl>
      </section>
      <section aria-labelledby="acceptance-confirmation">
        <h2 id="acceptance-confirmation">3. Explicit confirmation</h2>
        <p>
          Confirmation applies only to the recorded scope and observed results. It does not grant
          account/dashboard access, accept unrecorded work, establish product certification or prove
          safety outside the demonstrated limits.
        </p>
        <dl className="template-fields">
          <div>
            <dt>
              Adult client/representative: accepted, accepted with listed limitations, or not
              accepted
            </dt>
            <dd className="template-blank">Select explicitly; no acceptance recorded</dd>
          </div>
          <div>
            <dt>Signature and date, or controlled explicit-confirmation evidence reference</dt>
            <dd className="template-blank template-long">
              To be completed under the reviewed record procedure
            </dd>
          </div>
          <div>
            <dt>Operator confirmation, date and next action</dt>
            <dd className="template-blank">To be completed</dd>
          </div>
        </dl>
      </section>
    </main>
  );
}
