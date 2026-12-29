import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { ProfilePortalControl } from "@/components/profile-portal-control";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { readProfileRuntimeConfiguration } from "@/lib/profile-runtime-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Team profile publication",
  robots: { index: false, follow: false },
};

/** Team review behind live private admission; no render-time member projection or opt-in change. */
export default async function TeamPublicationPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>Team profile publication</h1>
      <StaffPageNavigation current="/team" />
      <p>
        Review active members who opted in. Approve exact details and order, then publish that
        approval to /team and the home team section. Private contacts, access roles and credentials
        never enter this feed.
      </p>
      <p>
        All active cofounders share ordinary team-editor authority. Other staff require their
        reviewed team-page permission; this page never grants it or changes the permanent owner.
      </p>
      <ProfilePortalControl
        scope="team"
        enabled={readProfileRuntimeConfiguration(runtimeEnvironment()) !== null}
      />
    </main>
  );
}
