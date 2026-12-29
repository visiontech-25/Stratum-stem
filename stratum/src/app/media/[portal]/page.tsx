import { runtimeEnvironment } from "@/lib/runtime-environment";
import { DocumentLink } from "@/components/document-link";
import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { mediaPortal } from "@/lib/media-contract";
import { MediaPortalControl } from "@/components/media-portal-control";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
import { readMediaRuntimeConfiguration } from "@/lib/media-runtime-configuration";
import { notFound } from "next/navigation";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Media entry portal", robots: { index: false, follow: false } };

/** Exact provider/image page behind live private admission; rendering reads no media records. */
export default async function MediaPortalPage({ params }: { params: Promise<{ portal: string }> }) {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  const result = mediaPortal.safeParse((await params).portal);
  if (!result.success) notFound();
  const portal = result.data;
  const enabled = readMediaRuntimeConfiguration(runtimeEnvironment()) !== null;
  return (
    <main className="page-gutter">
      <h1>{portal === "images" ? "Image links" : `${portal} video links`}</h1>
      <StaffPageNavigation />
      <DocumentLink href="/media">All media portals</DocumentLink>
      <p>
        Choose the explicit public destination. Save → approve → publish are separate operations; an
        ordinary save never sends a draft to a public feed.
      </p>
      <p>
        Separately reviewed history reads show ten same-record versions. Content-only revert
        rechecks current rights/host rules and both destinations, needs a genuinely new review
        reference and fresh own TOTP, and creates a new draft without restoring
        approval/publication. Withdraw first to change a published destination. History never loads
        the provider or establishes renewed rights/child-image permission.
      </p>
      <MediaPortalControl
        portal={portal}
        enabled={enabled}
        historyEnabled={enabled && runtimeEnvironment().MEDIA_HISTORY_REVERT_REVIEWED === "true"}
      />
    </main>
  );
}
