import type { NextRequest } from "next/server";
import { accountRecoveryStage, accountRecoveryMethodNotAllowed } from "@/lib/account-recovery-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
/** GET seals a bounded handoff and redirects locally; never exchanges or changes credentials. */
export const GET = accountRecoveryStage;
const deny = (request: NextRequest) => accountRecoveryMethodNotAllowed(request, "GET");
export { deny as POST, deny as HEAD, deny as OPTIONS, deny as PUT, deny as PATCH, deny as DELETE };
