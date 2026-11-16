import type { NextRequest } from "next/server";
import { contentPrepare, contentPost, contentMethodDenied } from "@/lib/content-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Host-only preparation, never private content reads on GET. */
export function GET(request: NextRequest) {
  return contentPrepare(request);
}
/** Fixed finite content portal operations with independently checked native authority. */
export function POST(request: NextRequest) {
  return contentPost(request);
}
export const HEAD = contentMethodDenied;
export const OPTIONS = contentMethodDenied;
export const PUT = contentMethodDenied;
export const PATCH = contentMethodDenied;
export const DELETE = contentMethodDenied;
