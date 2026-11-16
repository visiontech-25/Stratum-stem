import type { NextRequest } from "next/server";
import { profilePrepare, profilePost, profileMethodDenied } from "@/lib/profile-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Own-profile CSRF preparation only; GET never reads private fields. */
export function GET(request: NextRequest) {
  return profilePrepare(request, "own");
}
/** Fixed own-profile actions; the actor is determined from live authentication, not form identity. */
export function POST(request: NextRequest) {
  return profilePost(request, "own");
}
export const HEAD = profileMethodDenied;
export const OPTIONS = profileMethodDenied;
export const PUT = profileMethodDenied;
export const PATCH = profileMethodDenied;
export const DELETE = profileMethodDenied;
