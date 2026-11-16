import {
  publicRevalidationPost,
  publicRevalidationMethodDenied,
} from "@/lib/public-revalidation-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Narrow secret-authorized fixed six-tag invalidation; no visitor-refresh or deployment claim. */
export const POST = publicRevalidationPost;
export const GET = publicRevalidationMethodDenied;
export const HEAD = publicRevalidationMethodDenied;
export const OPTIONS = publicRevalidationMethodDenied;
export const PUT = publicRevalidationMethodDenied;
export const PATCH = publicRevalidationMethodDenied;
export const DELETE = publicRevalidationMethodDenied;
