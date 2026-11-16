import { z } from "zod";

export const publicTeamProfile = z.strictObject({
  publicId: z
    .string()
    .regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/),
  fields: z.strictObject({
    fullName: z.string().min(1).max(120),
    title: z.string().max(120),
    bio: z.string().max(2000),
    photoUrl: z.string().min(1).max(2048).nullable(),
    skills: z.array(z.string().min(1).max(80)).max(20),
    links: z
      .array(z.strictObject({ label: z.string().min(1).max(60), url: z.string().min(1).max(2048) }))
      .max(10),
  }),
});
export type PublicTeamProfile = z.infer<typeof publicTeamProfile>;
export type PublicTeamResult =
  | { state: "disabled" }
  | { state: "unavailable" }
  | { state: "published"; profiles: PublicTeamProfile[] };

/** Default-off public team configuration; independent of media and private profile credentials.
 * @returns Exact reviewed photo/professional host lists or null; empty lists permit no external URLs.
 */
export function publicTeamConfiguration(environment: Readonly<Record<string, string | undefined>>) {
  if (
    ["PUBLIC_TEAM_PROJECTION_REVIEWED", "PUBLIC_TEAM_PRIVACY_CSP_REVIEWED"].some(
      (key) => environment[key] !== "true",
    )
  )
    return null;
  const imageHosts = (environment.PUBLIC_TEAM_IMAGE_HOSTS ?? "").split(",").filter(Boolean);
  const linkHosts = (environment.PUBLIC_TEAM_LINK_HOSTS ?? "").split(",").filter(Boolean);
  if (
    [imageHosts, linkHosts].some(
      (hosts) =>
        hosts.length > 20 ||
        new Set(hosts).size !== hosts.length ||
        hosts.some((host) => !/^[a-z0-9](?:[a-z0-9-]*\.)+[a-z]{2,63}$/.test(host)),
    )
  )
    return null;
  return { imageHosts: Object.freeze(imageHosts), linkHosts: Object.freeze(linkHosts) };
}

/** Validates only published photo and professional URLs; never fetches links or accepts HTML.
 * @throws Error for unknown hosts, credentials, non-HTTPS, fragments, unsafe queries or non-raster photos.
 * @remarks URLs are publication data, not availability or rights evidence. Professional queries are denied.
 */
export function validatePublicTeamLinks(
  profile: PublicTeamProfile,
  config: { imageHosts: readonly string[]; linkHosts: readonly string[] },
) {
  const values = [
    ...profile.fields.links.map((link) => ({ url: link.url, photo: false })),
    ...(profile.fields.photoUrl === null ? [] : [{ url: profile.fields.photoUrl, photo: true }]),
  ];
  for (const value of values) {
    const url = new URL(value.url);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      url.href !== value.url ||
      /[\u0000- \u007f\\]/.test(value.url)
    )
      throw new Error("Invalid public profile URL.");
    if (
      value.photo
        ? !config.imageHosts.includes(url.hostname) ||
          !/\.(jpg|jpeg|png|webp|gif|avif)$/i.test(url.pathname) ||
          [...url.searchParams.keys()].some((key) =>
            /token|secret|password|signature|credential|key|auth/i.test(key),
          )
        : !config.linkHosts.includes(url.hostname) || Boolean(url.search)
    )
      throw new Error("Unreviewed public profile URL.");
  }
}
