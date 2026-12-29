import { runtimeEnvironment } from "@/lib/runtime-environment";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { MemberControl } from "@/components/member-control";
import { readMemberConfiguration } from "@/lib/member-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Private member access", robots: { index: false, follow: false } };

/** Protected member shell only; contacts/authority/directory are read solely through explicit independently authorized requests. */
export default async function MembersPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main id="main" className="page-gutter">
      <h1>Private member access</h1>
      <StaffPageNavigation current="/members" />
      <p>
        Current admitted cofounders manage ordinary staff role/sections and activation. Only the
        permanent owner manages another cofounder; no owner/self or classification mutation is
        available. Access changes require exact version and fresh own TOTP and revoke the target’s
        old sessions immediately.
      </p>
      <MemberControl enabled={readMemberConfiguration(runtimeEnvironment()) !== null} />
      <p>
        Invitations and intended-identity acceptance use a separate reviewed lifecycle. Directory
        access never sends invitations, establishes membership or approves team publication.
      </p>
    </main>
  );
}
