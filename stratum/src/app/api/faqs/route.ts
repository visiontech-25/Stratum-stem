import type { NextRequest } from "next/server";
import { faqPrepare, faqPost, faqMethodDenied } from "@/lib/faq-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** CSRF preparation only; opening a page cannot request private records. */
export function GET(request: NextRequest) {
  return faqPrepare(request);
}
/** Fixed native FAQ catalogue/history and exact own-TOTP content/publication/revert requests; no generic SQL. */
export function POST(request: NextRequest) {
  return faqPost(request);
}
export const HEAD = faqMethodDenied;
export const OPTIONS = faqMethodDenied;
export const PUT = faqMethodDenied;
export const PATCH = faqMethodDenied;
export const DELETE = faqMethodDenied;
