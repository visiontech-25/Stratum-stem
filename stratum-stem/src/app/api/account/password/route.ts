import { accountPassword } from "@/lib/account-auth-handlers";
import { accountMethodNotAllowed } from "@/lib/account-http";
import type { NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const POST = accountPassword;
const reject = (request: NextRequest) => accountMethodNotAllowed(request, "POST");
export {
  reject as GET,
  reject as HEAD,
  reject as OPTIONS,
  reject as PUT,
  reject as PATCH,
  reject as DELETE,
};
