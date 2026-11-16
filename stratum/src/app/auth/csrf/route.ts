import { type NextRequest } from "next/server";
import { staffCsrf } from "@/lib/staff-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  return staffCsrf(request);
}
