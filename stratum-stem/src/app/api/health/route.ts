import { httpLiveness } from "@/lib/http-liveness";

/** Public HTTP liveness route; independent of protected workflows and upstream services. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const GET = httpLiveness;
export const HEAD = httpLiveness;
export const POST = httpLiveness;
export const PUT = httpLiveness;
export const PATCH = httpLiveness;
export const DELETE = httpLiveness;
export const OPTIONS = httpLiveness;
