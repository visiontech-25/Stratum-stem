import { checkoutPost, checkoutMethodDenied } from "@/lib/checkout-http";
/** Fixed owned checkout API; only explicit POST can dispatch a reviewed one-shot provider initialization. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const POST = checkoutPost;
export const GET = checkoutMethodDenied;
export const HEAD = checkoutMethodDenied;
export const OPTIONS = checkoutMethodDenied;
export const PUT = checkoutMethodDenied;
export const PATCH = checkoutMethodDenied;
export const DELETE = checkoutMethodDenied;
