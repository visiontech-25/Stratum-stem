import { accountCsrf, accountMethodNotAllowed } from "@/lib/account-http";
import type { NextRequest } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const GET = accountCsrf;
const reject = (request: NextRequest) => accountMethodNotAllowed(request, "GET");
export {
  reject as POST,
  reject as HEAD,
  reject as OPTIONS,
  reject as PUT,
  reject as PATCH,
  reject as DELETE,
};
