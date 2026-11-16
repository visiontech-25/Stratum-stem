import type { NextRequest } from "next/server";
import { accountCredentialPost, credentialMethodNotAllowed } from "@/lib/account-credential-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Password-only supported SDK update after committed SQL denial and one-use claim. */
export const POST = (request: NextRequest) => accountCredentialPost(request, "password");
export {
  credentialMethodNotAllowed as GET,
  credentialMethodNotAllowed as HEAD,
  credentialMethodNotAllowed as OPTIONS,
  credentialMethodNotAllowed as PUT,
  credentialMethodNotAllowed as PATCH,
  credentialMethodNotAllowed as DELETE,
};
