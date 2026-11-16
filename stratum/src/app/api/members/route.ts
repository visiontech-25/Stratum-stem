import type { NextRequest } from "next/server";
import { memberPrepare, memberPost, memberMethodDenied } from "@/lib/member-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Signed CSRF preparation only; no directory data appears on GET. */
export function GET(request: NextRequest) {
  return memberPrepare(request);
}
/** Fixed private cofounder directory/own factors/exact member access change. */
export function POST(request: NextRequest) {
  return memberPost(request);
}
export const HEAD = memberMethodDenied;
export const OPTIONS = memberMethodDenied;
export const PUT = memberMethodDenied;
export const PATCH = memberMethodDenied;
export const DELETE = memberMethodDenied;
