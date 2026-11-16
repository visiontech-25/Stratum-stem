import { z } from "zod";

export const videoProvider = z.enum(["youtube", "vimeo", "tiktok", "instagram", "facebook"]);
export type VideoProvider = z.infer<typeof videoProvider>;
export type MediaLink = { provider: VideoProvider | "image"; url: string; embed: string | null };
const ID = /^[A-Za-z0-9_-]{11}$/;

/** Validates a bounded public HTTPS URL without fetching, resolving DNS or adopting iframe HTML.
 * @param value Public media URL, at most 2048 characters; no URL credentials, ports or fragments.
 * @returns Parsed URL. No accessibility, rights, provider acceptance or permanence is established.
 * @throws Error for malformed, non-HTTPS or secret-bearing query fields.
 */
export function publicMediaUrl(value: string): URL {
  if (
    typeof value !== "string" ||
    value.length > 2048 ||
    value !== value.trim() ||
    /[\u0000- \u007f\\]/.test(value)
  )
    throw new Error("Invalid public media link.");
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    [...url.searchParams.keys()].some((key) =>
      /token|secret|password|signature|credential|key|auth/i.test(key),
    )
  )
    throw new Error("Invalid public media link.");
  return url;
}

/** Converts a reviewed provider watch URL into a fixed player URL, never caller HTML or a proxy.
 * @param provider The portal's fixed provider; cross-provider links are rejected.
 * @param value Public watch/reel URL. Vimeo unlisted hashes are public bearer-like share values.
 * @returns Canonical watch URL plus supported player URL, or external-only fallback for Meta.
 * @throws Error for unknown host/path/ID; private/embed-disabled content can still fail at playback.
 * @example videoMediaLink("youtube", "https://www.youtube.com/watch?v=M7lc1UVf-VE")
 */
export function videoMediaLink(provider: VideoProvider, value: string): MediaLink {
  videoProvider.parse(provider);
  const url = publicMediaUrl(value),
    host = url.hostname,
    segments = url.pathname.split("/").filter(Boolean);
  if (provider === "youtube") {
    let id: string | null = null;
    if (host === "youtu.be" && segments.length === 1) id = segments[0];
    else if (["youtube.com", "www.youtube.com", "m.youtube.com"].includes(host)) {
      if (url.pathname === "/watch" && url.searchParams.getAll("v").length === 1)
        id = url.searchParams.get("v");
      else if (segments.length === 2 && ["shorts", "live", "embed"].includes(segments[0]))
        id = segments[1];
    }
    if (!id || !ID.test(id)) throw new Error("Use a supported YouTube video link.");
    return {
      provider,
      url: `https://www.youtube.com/watch?v=${id}`,
      embed: `https://www.youtube.com/embed/${id}?autoplay=0`,
    };
  }
  if (provider === "vimeo") {
    if (!["vimeo.com", "www.vimeo.com", "player.vimeo.com"].includes(host))
      throw new Error("Use a supported Vimeo video link.");
    if (host === "player.vimeo.com") {
      if (segments.length !== 2 || segments[0] !== "video")
        throw new Error("Use a supported Vimeo player link.");
      segments.shift();
    }
    const queryHashes = url.searchParams.getAll("h");
    if (
      queryHashes.length > 1 ||
      (segments[1] && queryHashes.length && segments[1] !== queryHashes[0])
    )
      throw new Error("Conflicting Vimeo share hashes.");
    const id = segments[0],
      hash = segments[1] ?? queryHashes[0];
    if (
      segments.length > 2 ||
      !/^\d{1,20}$/.test(id ?? "") ||
      (hash !== null && hash !== undefined && !/^[a-f0-9]{6,64}$/.test(hash)) ||
      url.searchParams.getAll("h").length > 1
    )
      throw new Error("Use a supported Vimeo video link.");
    return {
      provider,
      url: `https://vimeo.com/${id}${hash ? `/${hash}` : ""}`,
      embed: `https://player.vimeo.com/video/${id}${hash ? `?h=${hash}&autoplay=0` : "?autoplay=0"}`,
    };
  }
  if (provider === "tiktok") {
    if (
      !["www.tiktok.com", "tiktok.com"].includes(host) ||
      segments.length !== 3 ||
      !/^@[A-Za-z0-9_.]{1,64}$/.test(segments[0]) ||
      segments[1] !== "video" ||
      !/^\d{8,24}$/.test(segments[2])
    )
      throw new Error("Use the full TikTok video link, not a redirect/share short link.");
    return {
      provider,
      url: `https://www.tiktok.com/${segments.join("/")}`,
      embed: `https://www.tiktok.com/player/v1/${segments[2]}?autoplay=0`,
    };
  }
  if (provider === "instagram") {
    if (
      !["www.instagram.com", "instagram.com"].includes(host) ||
      segments.length !== 2 ||
      !["p", "reel", "tv"].includes(segments[0]) ||
      !/^[A-Za-z0-9_-]{5,64}$/.test(segments[1])
    )
      throw new Error("Use a public Instagram post or reel link.");
    // No undocumented iframe or automatic third-party SDK. A reviewed SDK integration is separate.
    return { provider, url: `https://www.instagram.com/${segments.join("/")}/`, embed: null };
  }
  if (!["www.facebook.com", "facebook.com", "m.facebook.com"].includes(host))
    throw new Error("Use a public Facebook video link.");
  const id =
    url.pathname === "/watch" || url.pathname === "/watch/" || url.pathname === "/video.php"
      ? url.searchParams.getAll("v").length === 1
        ? url.searchParams.get("v")
        : null
      : segments.length === 2 && segments[0] === "reel"
        ? segments[1]
        : segments.length === 3 && segments[1] === "videos"
          ? segments[2]
          : null;
  if (!id || !/^\d{1,24}$/.test(id))
    throw new Error("Use a full public Facebook video link, not a redirect/share short link.");
  // Official docs recommend the SDK; do not fabricate deprecated iframe compatibility.
  const path =
    segments[0] === "reel"
      ? `reel/${id}/`
      : segments.length === 3 && segments[1] === "videos" && /^[A-Za-z0-9._-]+$/.test(segments[0])
        ? `${segments[0]}/videos/${id}/`
        : `watch/?v=${id}`;
  return { provider, url: `https://www.facebook.com/${path}`, embed: null };
}

/** Accepts direct raster image URLs on exact reviewed hosts, without a Storage upload or proxy.
 * @param hosts Exact HTTPS hostname allowlist, separately reviewed alongside CSP. Empty denies all.
 * @returns A canonical public link; browser failure still needs a distinct unavailable state.
 * @throws Error for unknown hosts, active SVG/HTML formats or non-direct image paths.
 */
export function imageMediaLink(value: string, hosts: readonly string[]): MediaLink {
  const url = publicMediaUrl(value);
  if (!hosts.includes(url.hostname) || !/\.(?:jpg|jpeg|png|webp|gif|avif)$/i.test(url.pathname))
    throw new Error("Use a reviewed direct raster-image link.");
  return { provider: "image", url: url.href, embed: null };
}
