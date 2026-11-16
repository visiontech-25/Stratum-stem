import {
  billingSettingsPrepare,
  billingSettingsPost,
  billingSettingsMethodDenied,
} from "@/lib/billing-settings-http";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const GET = billingSettingsPrepare;
export const POST = billingSettingsPost;
export const HEAD = billingSettingsMethodDenied;
export const OPTIONS = billingSettingsMethodDenied;
export const PUT = billingSettingsMethodDenied;
export const PATCH = billingSettingsMethodDenied;
export const DELETE = billingSettingsMethodDenied;
