import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { FaqPortalControl } from "@/components/faq-portal-control";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { readFaqRuntimeConfiguration } from "@/lib/faq-runtime-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "FAQ publication", robots: { index: false, follow: false } };

/** FAQ editor behind live private admission; each private read/change retains its native FAQ authority check. */
export default async function FaqsPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  const enabled = readFaqRuntimeConfiguration(runtimeEnvironment()) !== null;
  return (
    <main id="main" className="page-gutter">
      <h1>FAQ publication</h1>
      <StaffPageNavigation current="/faqs" />
      <p>
        Author plain questions and answers for an exact Home or Academy destination. Save, approve,
        publish and withdraw are separate version-bound requests with native cofounder or exact
        FAQ-section authority.
      </p>
      <p>
        Reviewed history reads show ten immutable same-record versions at a time. Content-only
        revert requires an exact earlier source, a new genuine review reference and fresh own TOTP;
        it creates a new draft, never restores approval, and leaves the public snapshot unchanged.
        Withdraw first if the earlier destination differs. Cross-site private preview remains
        unfinished. Publication/withdrawal now durably enqueue fixed cache invalidation; delivery
        evidence is separate and never proves a visitor refreshed.
      </p>
      <FaqPortalControl
        enabled={enabled}
        historyEnabled={enabled && runtimeEnvironment().FAQ_HISTORY_REVERT_REVIEWED === "true"}
      />
    </main>
  );
}
