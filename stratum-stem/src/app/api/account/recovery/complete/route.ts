import type { NextRequest } from "next/server";
import {
  accountRecoveryComplete,
  accountRecoveryMethodNotAllowed,
} from "@/lib/account-recovery-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** Explicit password completion only; selected PKCE exchange never publishes recovered login cookies. */
export const POST = accountRecoveryComplete;
const deny = (request: NextRequest) => accountRecoveryMethodNotAllowed(request);
export { deny as GET, deny as HEAD, deny as OPTIONS, deny as PUT, deny as PATCH, deny as DELETE };
