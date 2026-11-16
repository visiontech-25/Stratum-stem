import { z } from "zod";

/** Fixed published-only media placement; no private selector or arbitrary destination. */
export const publicMediaDestination = z.enum([
  "home.showcase",
  "studio.media",
  "academy.media",
  "portfolio.media",
]);
/** Exact current published media snapshot, with independent public identity and retained version. */
export const publicMediaItem = z.strictObject({
  publicId: z
    .string()
    .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
  version: z.number().int().min(1).max(2147483646),
  portal: z.enum(["images", "youtube", "vimeo", "tiktok", "instagram", "facebook"]),
  title: z.string().min(1).max(160),
  description: z.string().max(1000),
  alt: z.string().max(300),
  url: z.string().min(1).max(2048),
  position: z.number().int().min(0).max(999),
});
export type PublicMediaItem = z.infer<typeof publicMediaItem>;
export type PublicMediaResult =
  | { state: "disabled" }
  | { state: "unavailable" }
  | { state: "published"; items: PublicMediaItem[] };

/** Validates only public projection URLs and derives fixed players, never private drafts or iframe HTML.
 * @returns Canonical public URL/player or throws. Meta remains external-only; reachability is unknown.
 */
export function publicMediaSource(item: PublicMediaItem, imageHosts: readonly string[]) {
  const url = new URL(item.url);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    /[\u0000- \u007f\\]/.test(item.url)
  )
    throw new Error("Invalid published media.");
  let embed: string | null = null;
  switch (item.portal) {
    case "youtube": {
      const match = /^https:\/\/www\.youtube\.com\/watch\?v=([A-Za-z0-9_-]{11})$/.exec(item.url);
      if (!match) throw new Error("Invalid YouTube projection.");
      embed = `https://www.youtube.com/embed/${match[1]}?autoplay=0`;
      break;
    }
    case "vimeo": {
      const match = /^https:\/\/vimeo\.com\/(\d{1,20})(?:\/([a-f0-9]{6,64}))?$/.exec(item.url);
      if (!match) throw new Error("Invalid Vimeo projection.");
      embed = `https://player.vimeo.com/video/${match[1]}${match[2] ? `?h=${match[2]}&autoplay=0` : "?autoplay=0"}`;
      break;
    }
    case "tiktok": {
      const match = /^https:\/\/www\.tiktok\.com\/@[A-Za-z0-9_.]{1,64}\/video\/(\d{8,24})$/.exec(
        item.url,
      );
      if (!match) throw new Error("Invalid TikTok projection.");
      embed = `https://www.tiktok.com/player/v1/${match[1]}?autoplay=0`;
      break;
    }
    case "instagram":
      if (!/^https:\/\/www\.instagram\.com\/(?:p|reel|tv)\/[A-Za-z0-9_-]{5,64}\/$/.test(item.url))
        throw new Error("Invalid Instagram projection.");
      break;
    case "facebook":
      if (
        !/^https:\/\/www\.facebook\.com\/(?:watch\/\?v=\d{1,24}|reel\/\d{1,24}\/?|[A-Za-z0-9._-]+\/videos\/\d{1,24}\/?)$/.test(
          item.url,
        )
      )
        throw new Error("Invalid Facebook projection.");
      break;
    case "images":
      if (
        !imageHosts.includes(url.hostname) ||
        !/\.(jpg|jpeg|png|webp|gif|avif)$/i.test(url.pathname) ||
        !item.alt.trim() ||
        [...url.searchParams.keys()].some((key) =>
          /token|secret|password|signature|credential|key|auth/i.test(key),
        )
      )
        throw new Error("Invalid image projection.");
  }
  return { url: url.href, embed };
}

/** Configuration-only exact image hosts, default off and bounded; must match the operator-approved DB list. */
export function publicMediaConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
) {
  if (
    [
      "PUBLIC_MEDIA_PROJECTION_REVIEWED",
      "PUBLIC_MEDIA_PRIVACY_CSP_REVIEWED",
      "PUBLIC_MEDIA_IDENTITIES_SQL_REVIEWED",
    ].some((key) => environment[key] !== "true")
  )
    return null;
  const hosts = (environment.PUBLIC_MEDIA_IMAGE_HOSTS ?? "").split(",").filter(Boolean);
  if (
    hosts.length > 20 ||
    new Set(hosts).size !== hosts.length ||
    hosts.some((host) => !/^[a-z0-9](?:[a-z0-9-]*\.)+[a-z]{2,63}$/.test(host))
  )
    return null;
  return { imageHosts: Object.freeze(hosts) };
}
