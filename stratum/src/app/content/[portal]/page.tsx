import { runtimeEnvironment } from "@/lib/runtime-environment";
import { notFound } from "next/navigation";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { ContentPortalControl } from "@/components/content-portal-control";
import { contentPortal } from "@/lib/content-public-contract";
import { readContentRuntimeConfiguration } from "@/lib/content-runtime-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Reviewed content editor",
  robots: { index: false, follow: false },
};
/** Live admitted finite portal shell. Rendering performs no content read, publication or provider fetch. */
export default async function ContentPage({ params }: { params: Promise<{ portal: string }> }) {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  const parsed = contentPortal.safeParse((await params).portal);
  if (!parsed.success) notFound();
  return (
    <main id="main" className="page-gutter">
      <h1>Reviewed {parsed.data} content</h1>
      <StaffPageNavigation />
      <p>
        Every operation independently checks current native section authority. Save/revert creates a
        draft; approval and public publication are separate. Existing contacts, FAQ, media, team,
        legal and pricing keep their own portals.
      </p>
      <ContentPortalControl
        key={parsed.data}
        portal={parsed.data}
        enabled={readContentRuntimeConfiguration(runtimeEnvironment()) !== null}
      />
    </main>
  );
}
