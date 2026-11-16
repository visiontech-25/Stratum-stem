import { PublishedCataloguePage } from "@/components/published-catalogue-page";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = { title: "Published service details" };
/** Awaited canonical public service slug; no private draft or availability read. */
export default async function ServicePage({ params }: { params: Promise<{ slug: string }> }) {
  return <PublishedCataloguePage portal="services" slug={(await params).slug} />;
}
