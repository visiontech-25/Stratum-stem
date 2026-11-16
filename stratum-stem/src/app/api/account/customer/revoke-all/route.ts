import { customerRevokeAll, customerMethodNotAllowed } from "@/lib/customer-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const POST = customerRevokeAll;
export {
  customerMethodNotAllowed as GET,
  customerMethodNotAllowed as HEAD,
  customerMethodNotAllowed as OPTIONS,
  customerMethodNotAllowed as PUT,
  customerMethodNotAllowed as PATCH,
  customerMethodNotAllowed as DELETE,
};
