import { publicVisitPost, publicVisitMethodDenied } from "@/lib/visit-http";

/** Optional consented visit BFF; all methods except POST remain inert. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const POST = publicVisitPost;
export const GET = publicVisitMethodDenied;
export const HEAD = publicVisitMethodDenied;
export const PUT = publicVisitMethodDenied;
export const PATCH = publicVisitMethodDenied;
export const DELETE = publicVisitMethodDenied;
export const OPTIONS = publicVisitMethodDenied;
