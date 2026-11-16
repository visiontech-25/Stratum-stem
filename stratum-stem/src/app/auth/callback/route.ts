import { accountCallback, accountCallbackStage } from "@/lib/account-auth-handlers";
import { accountMethodNotAllowed } from "@/lib/account-http";
import type { NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
// GET only stages a temporary encrypted handoff. Only a CSRF-protected POST exchanges it.
export const GET = accountCallbackStage;
export const POST = accountCallback;
const reject = (request: NextRequest) => accountMethodNotAllowed(request, "GET, POST");
export { reject as HEAD, reject as OPTIONS, reject as PUT, reject as PATCH, reject as DELETE };
