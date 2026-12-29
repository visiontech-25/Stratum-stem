import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { z } from "zod";
import { readFoundationConfiguration } from "./configuration";
import {
  publicTeamConfiguration,
  publicTeamProfile,
  validatePublicTeamLinks,
  type PublicTeamResult,
} from "./public-team-contract";

/** Reads only the fixed opted-in published team projection using the public publishable key.
 * @returns Disabled, unavailable, or the actual ordered list (which may be empty).
 * @remarks No visitor-selected endpoint, Auth cookie, private identity, provider fetch or database credential.
 * A six-second deadline and 16 MiB byte ceiling bound aggregate profiles; failures never become empty data.
 */
export async function readPublishedTeam(): Promise<PublicTeamResult> {
  const config = publicTeamConfiguration(runtimeEnvironment());
  if (!config) return { state: "disabled" };
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, response: Response | undefined;
  const controller = new AbortController(),
    timer = setTimeout(() => controller.abort(), 6000);
  let rejectCancellation!: (reason: Error) => void;
  const cancelled = new Promise<never>((_, reject) => {
    rejectCancellation = reject;
  });
  controller.signal.addEventListener(
    "abort",
    () => rejectCancellation(new Error("Team projection deadline.")),
    { once: true },
  );
  const wait = <T>(work: Promise<T>): Promise<T> => Promise.race([work, cancelled]);
  try {
    const foundation = readFoundationConfiguration(runtimeEnvironment());
    if (foundation.state !== "configured") return { state: "disabled" };
    const pending = fetch(`${foundation.supabaseUrl}/rest/v1/rpc/read_published_team`, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
      signal: controller.signal,
      headers: {
        apikey: foundation.publishableKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: "{}",
    });
    void pending.then(
      (late) => {
        if (controller.signal.aborted && late.body) void late.body.cancel().catch(() => undefined);
      },
      () => undefined,
    );
    response = await wait(pending);
    if (
      response.status !== 200 ||
      response.headers.get("content-type")?.split(";")[0] !== "application/json" ||
      !response.body
    )
      throw new Error("Team projection unavailable.");
    const declared = response.headers.get("content-length");
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 16777216))
      throw new Error("Team projection too large.");
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const next = await wait(reader.read());
      if (controller.signal.aborted) throw new Error("Team projection interrupted.");
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 16777216) throw new Error("Team projection too large.");
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const profiles = z
      .array(publicTeamProfile)
      .max(500)
      .parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (new Set(profiles.map((profile) => profile.publicId)).size !== profiles.length)
      throw new Error("Duplicate public profiles.");
    for (const profile of profiles) validatePublicTeamLinks(profile, config);
    return { state: "published", profiles };
  } catch {
    return { state: "unavailable" };
  } finally {
    clearTimeout(timer);
    if (reader) {
      void reader.cancel().catch(() => undefined);
      try {
        reader.releaseLock();
      } catch {
        /* No publication evidence from cleanup. */
      }
    } else if (response?.body) void response.body.cancel().catch(() => undefined);
    controller.abort();
    void cancelled.catch(() => undefined);
  }
}
