import { NextRequest } from "next/server";
import { mediaPortal } from "@/lib/media-contract";
import { mediaPrepare, mediaPost, mediaMethodDenied } from "@/lib/media-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
type Context = { params: Promise<{ portal: string }> };

/** Fixed allowlisted portal preparation; no media/private/provider read. */
export async function GET(request: NextRequest, context: Context) {
  const portal = mediaPortal.safeParse((await context.params).portal);
  return portal.success ? mediaPrepare(request, portal.data) : mediaMethodDenied(request);
}
/** Fixed portal catalogue/history and own-TOTP content/publication/revert; no URL fetch or generic SQL. */
export async function POST(request: NextRequest, context: Context) {
  const portal = mediaPortal.safeParse((await context.params).portal);
  return portal.success ? mediaPost(request, portal.data) : mediaMethodDenied(request);
}
export const HEAD = mediaMethodDenied;
export const OPTIONS = mediaMethodDenied;
export const PUT = mediaMethodDenied;
export const PATCH = mediaMethodDenied;
export const DELETE = mediaMethodDenied;
