import { requireStaffPageAdmission } from "@/lib/staff-page-admission";
import { StaffPageUnavailable } from "@/components/staff-page-unavailable";
import { mediaPortal } from "@/lib/media-contract";
import { StaffPageNavigation } from "@/components/staff-page-navigation";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Media portals", robots: { index: false, follow: false } };

/** Media navigation behind live private admission; no media projection or provider work on render. */
export default async function MediaIndexPage() {
  if (!(await requireStaffPageAdmission())) return <StaffPageUnavailable />;
  return (
    <main className="page-gutter">
      <h1>Media entry portals</h1>
      <StaffPageNavigation />
      <p>
        Video providers and images have separate entry pages. Every record has a fixed destination
        and versioned approval state.
      </p>
      <ul>
        {mediaPortal.options.map((portal) => (
          <li key={portal}>
            <a href={`/media/${portal}`}>
              {portal === "images" ? "Images — direct raster links" : `${portal} videos`}
            </a>
          </li>
        ))}
      </ul>
      <p>
        Public team details, plans/pricing, membership and private payment records are separate
        workflows—not media records. Their full editors remain pending.
      </p>
    </main>
  );
}
