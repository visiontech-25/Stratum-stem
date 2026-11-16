import type { NextRequest } from "next/server";
import {
  accountRecoveryRequest,
  accountRecoveryMethodNotAllowed,
} from "@/lib/account-recovery-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Generic recovery email request; two distinct CAPTCHA tokens, no identity lookup or admission. */
export const POST = accountRecoveryRequest;
const deny = (request: NextRequest) => accountRecoveryMethodNotAllowed(request);
export { deny as GET, deny as HEAD, deny as OPTIONS, deny as PUT, deny as PATCH, deny as DELETE };
