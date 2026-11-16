import type { NextRequest } from "next/server";
import { planPrepare, planPost, planMethodDenied } from "@/lib/plan-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Fixed plans CSRF preparation only; GET cannot read or publish prices. */
export function GET(request: NextRequest) {
  return planPrepare(request);
}
/** Exact plans operations; never a payment-provider or financial ledger dispatcher. */
export function POST(request: NextRequest) {
  return planPost(request);
}
export const HEAD = planMethodDenied;
export const OPTIONS = planMethodDenied;
export const PUT = planMethodDenied;
export const PATCH = planMethodDenied;
export const DELETE = planMethodDenied;
