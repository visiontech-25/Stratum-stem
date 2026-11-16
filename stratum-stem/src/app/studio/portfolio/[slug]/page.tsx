import { PublishedCataloguePage } from "@/components/published-catalogue-page";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Published case study" };
/** Awaited canonical case-study slug; private client identity/evidence is never queried. */
export default async function CaseStudyPage({ params }: { params: Promise<{ slug: string }> }) {
  return <PublishedCataloguePage portal="portfolio" slug={(await params).slug} />;
}
