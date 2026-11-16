import type { NextRequest } from "next/server";
import {
  invitationAcceptancePrepare,
  invitationAcceptancePost,
  invitationAcceptanceMethodDenied,
} from "@/lib/invitation-acceptance-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Prepares signed CSRF only; GET never reads or consumes an invitation. */
export function GET(request: NextRequest) {
  return invitationAcceptancePrepare(request);
}
/** Explicit exact intended-identity review/factors/atomic acceptance without operational admission. */
export function POST(request: NextRequest) {
  return invitationAcceptancePost(request);
}
export const HEAD = invitationAcceptanceMethodDenied;
export const OPTIONS = invitationAcceptanceMethodDenied;
export const PUT = invitationAcceptanceMethodDenied;
export const PATCH = invitationAcceptanceMethodDenied;
export const DELETE = invitationAcceptanceMethodDenied;
