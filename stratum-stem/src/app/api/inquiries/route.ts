import {
  publicInquiryPrepare,
  publicInquiryPost,
  publicInquiryMethodDenied,
} from "@/lib/inquiry-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const GET = publicInquiryPrepare;
export const POST = publicInquiryPost;
export const HEAD = publicInquiryMethodDenied;
export const PUT = publicInquiryMethodDenied;
export const PATCH = publicInquiryMethodDenied;
export const DELETE = publicInquiryMethodDenied;
export const OPTIONS = publicInquiryMethodDenied;
