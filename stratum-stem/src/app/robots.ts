import type { MetadataRoute } from "next";
import { isSiteIndexable, resolveSiteOrigin } from "@/lib/seo";

export default function robots(): MetadataRoute.Robots {
  if (!isSiteIndexable()) {
    return { rules: { userAgent: "*", disallow: "/" } };
  }
  const origin = resolveSiteOrigin();
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [
        "/account",
        "/account/",
        "/login",
        "/register",
        "/forgot-password",
        "/reset-password",
        "/auth/",
        "/pay/",
        "/api/",
      ],
    },
    sitemap: `${origin}/sitemap.xml`,
    host: origin,
  };
}
