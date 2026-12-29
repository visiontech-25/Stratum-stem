import type { MetadataRoute } from "next";
import { resolveSiteOrigin } from "@/lib/seo";

const PUBLIC_ROUTES = [
  { path: "/", priority: 1.0, changeFrequency: "weekly" as const },
  { path: "/services", priority: 0.9, changeFrequency: "weekly" as const },
  { path: "/studio", priority: 0.9, changeFrequency: "weekly" as const },
  { path: "/studio/brief", priority: 0.8, changeFrequency: "monthly" as const },
  { path: "/studio/portfolio", priority: 0.8, changeFrequency: "weekly" as const },
  { path: "/academy", priority: 0.9, changeFrequency: "weekly" as const },
  { path: "/academy/classes", priority: 0.9, changeFrequency: "weekly" as const },
  { path: "/academy/plans", priority: 0.85, changeFrequency: "weekly" as const },
  { path: "/academy/book", priority: 0.8, changeFrequency: "monthly" as const },
  { path: "/demo", priority: 0.85, changeFrequency: "weekly" as const },
  { path: "/workshop-visit", priority: 0.75, changeFrequency: "monthly" as const },
  { path: "/team", priority: 0.7, changeFrequency: "monthly" as const },
  { path: "/contact", priority: 0.8, changeFrequency: "monthly" as const },
  { path: "/inquiry", priority: 0.75, changeFrequency: "monthly" as const },
  { path: "/terms", priority: 0.4, changeFrequency: "yearly" as const },
  { path: "/privacy", priority: 0.4, changeFrequency: "yearly" as const },
];

export default function sitemap(): MetadataRoute.Sitemap {
  const origin = resolveSiteOrigin();
  const lastModified = new Date();
  return PUBLIC_ROUTES.map(({ path, priority, changeFrequency }) => ({
    url: `${origin}${path === "/" ? "" : path}`,
    lastModified,
    changeFrequency,
    priority,
  }));
}
