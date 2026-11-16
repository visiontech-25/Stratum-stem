import type { NextRequest } from "next/server";
import { contactPrepare, contactPost, contactMethodDenied } from "@/lib/contact-settings-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Host-bound CSRF preparation only; no contact record reads on GET. */
export function GET(request: NextRequest) {
  return contactPrepare(request);
}
/** Fixed native contact read/factor/own-TOTP mutation, never generic setting keys. */
export function POST(request: NextRequest) {
  return contactPost(request);
}
export const HEAD = contactMethodDenied;
export const OPTIONS = contactMethodDenied;
export const PUT = contactMethodDenied;
export const PATCH = contactMethodDenied;
export const DELETE = contactMethodDenied;
