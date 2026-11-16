import { PublishedCataloguePage } from "@/components/published-catalogue-page";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Published course details" };
/** Awaited canonical course slug; course display never reserves a place or enrolls a student. */
export default async function CoursePage({ params }: { params: Promise<{ slug: string }> }) {
  return <PublishedCataloguePage portal="courses" slug={(await params).slug} />;
}
