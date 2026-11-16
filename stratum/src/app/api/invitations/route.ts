import type { NextRequest } from "next/server";
import { invitationPrepare, invitationPost, invitationMethodDenied } from "@/lib/invitation-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Signed CSRF preparation only; no invitation credentials/data on GET. */
export function GET(request: NextRequest) {
  return invitationPrepare(request);
}
/** Fixed invitation metadata/factors/lifecycle command; never recipient activation or provider relay. */
export function POST(request: NextRequest) {
  return invitationPost(request);
}
export const HEAD = invitationMethodDenied;
export const OPTIONS = invitationMethodDenied;
export const PUT = invitationMethodDenied;
export const PATCH = invitationMethodDenied;
export const DELETE = invitationMethodDenied;
