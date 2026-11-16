import { type NextRequest } from "next/server";
import { staffComplete } from "@/lib/staff-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: NextRequest) {
  return staffComplete(request);
}
