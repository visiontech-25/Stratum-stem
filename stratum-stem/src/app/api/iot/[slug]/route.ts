import { publicIotRead, publicIotMethodDenied } from "@/lib/iot-public-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Read public measurements for the canonical project route; all validation stays in the fixed reader. */
export async function GET(request: Request, context: { params: Promise<{ slug: string }> }) {
  return publicIotRead(request, (await context.params).slug);
}
export const POST = publicIotMethodDenied;
export const PUT = publicIotMethodDenied;
export const PATCH = publicIotMethodDenied;
export const DELETE = publicIotMethodDenied;
export const OPTIONS = publicIotMethodDenied;
export const HEAD = publicIotMethodDenied;
