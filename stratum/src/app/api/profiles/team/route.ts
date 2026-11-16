import type { NextRequest } from "next/server";
import { profilePrepare, profilePost, profileMethodDenied } from "@/lib/profile-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Team-editor CSRF preparation only; GET never reads members or publications. */
export function GET(request: NextRequest) {
  return profilePrepare(request, "team");
}
/** Fixed team review actions; cannot change another person's fields or enable their opt-in. */
export function POST(request: NextRequest) {
  return profilePost(request, "team");
}
export const HEAD = profileMethodDenied;
export const OPTIONS = profileMethodDenied;
export const PUT = profileMethodDenied;
export const PATCH = profileMethodDenied;
export const DELETE = profileMethodDenied;
