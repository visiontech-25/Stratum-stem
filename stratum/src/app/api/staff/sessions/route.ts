import { type NextRequest } from "next/server";
import { staffPost } from "@/lib/staff-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: NextRequest) {
  return staffPost(request, "sessions");
}
