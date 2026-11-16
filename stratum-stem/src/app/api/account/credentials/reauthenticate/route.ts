import type { NextRequest } from "next/server";
import { accountCredentialPost, credentialMethodNotAllowed } from "@/lib/account-credential-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Explicit signed-CSRF nonce request; never a render-time provider call or delivery guarantee. */
export const POST = (request: NextRequest) => accountCredentialPost(request, "reauthenticate");
export {
  credentialMethodNotAllowed as GET,
  credentialMethodNotAllowed as HEAD,
  credentialMethodNotAllowed as OPTIONS,
  credentialMethodNotAllowed as PUT,
  credentialMethodNotAllowed as PATCH,
  credentialMethodNotAllowed as DELETE,
};
