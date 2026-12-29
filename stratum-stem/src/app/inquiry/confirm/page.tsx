import { runtimeEnvironment } from "@/lib/runtime-environment";
import { headers } from "next/headers";
import { InquiryForm } from "@/components/inquiry-form";
import { PublicPageShell } from "@/components/public-page-shell";
import { inquiryPresentation } from "@/lib/inquiry-configuration";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;
export const metadata = {
  title: "Confirm inquiry reply address",
  robots: { index: false, follow: false },
};

/** GET stages a fragment only; confirmation consumption requires the explicit guarded form POST. */
export default async function InquiryConfirmationPage() {
  const access = inquiryPresentation(await headers(), runtimeEnvironment(), "/inquiry/confirm");
  return (
    <PublicPageShell
      current="/contact"
      eyebrow="Reply address only"
      title="Confirm inquiry reply address"
      description="This link grants no account membership or access to previous correspondence. Opening it does not consume confirmation."
    >
      <InquiryForm access={access} confirmation />
    </PublicPageShell>
  );
}
