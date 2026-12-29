import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { z } from "zod";
import { readFoundationConfiguration } from "./configuration";
import {
  contentPortal,
  publicContentRecord,
  type ContentPortal,
  type PublicContentResult,
} from "./public-content-contract";

/** Fixed published-only content RPC using the existing publishable key, never privileged database/Auth credentials.
 * @param portal Finite public category; validation rejects arbitrary tables/paths.
 * @returns Valid current ordered snapshots (including honest empty), disabled or unavailable.
 * @remarks Six-second total deadline, 4 MiB body and 100-record bound; no retry, private read, cache or provider URL fetch.
 * Dashboard records require the reviewed native IoT publication filter; ordinary case studies remain available without it.
 */
export async function readPublishedContent(portal: ContentPortal): Promise<PublicContentResult> {
  if (
    runtimeEnvironment().PUBLIC_CONTENT_READ_REVIEWED !== "true" ||
    runtimeEnvironment().PUBLIC_CONTENT_SQL_REVIEWED !== "true" ||
    runtimeEnvironment().PUBLIC_PORTFOLIO_MEDIA_SQL_REVIEWED !== "true"
  )
    return { state: "disabled" };
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, response: Response | undefined;
  const controller = new AbortController(),
    timer = setTimeout(() => controller.abort(), 6000);
  let rejectCancellation!: (reason: Error) => void;
  const cancelled = new Promise<never>((_, reject) => {
    rejectCancellation = reject;
  });
  controller.signal.addEventListener(
    "abort",
    () => rejectCancellation(new Error("Content deadline.")),
    { once: true },
  );
  const wait = <T>(work: Promise<T>): Promise<T> => Promise.race([work, cancelled]);
  try {
    const selected = contentPortal.parse(portal),
      foundation = readFoundationConfiguration(runtimeEnvironment());
    if (foundation.state !== "configured") return { state: "disabled" };
    const pending = fetch(`${foundation.supabaseUrl}/rest/v1/rpc/read_published_content`, {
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
      body: JSON.stringify({ p_portal: selected }),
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
      throw new Error("Content unavailable.");
    const declared = response.headers.get("content-length");
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 4000000))
      throw new Error("Content too large.");
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const next = await wait(reader.read());
      if (controller.signal.aborted) throw new Error("Interrupted.");
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 4000000) throw new Error("Content too large.");
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const records = z
      .array(publicContentRecord)
      .max(100)
      .parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    if (
      controller.signal.aborted ||
      records.some(
        (row, index) =>
          row.fields.portal !== selected ||
          (index > 0 &&
            (row.fields.position < records[index - 1].fields.position ||
              (row.fields.position === records[index - 1].fields.position &&
                row.publicId <= records[index - 1].publicId))),
      ) ||
      new Set(records.map((row) => row.publicId)).size !== records.length ||
      new Set(records.map((row) => row.fields.slug)).size !== records.length
    )
      throw new Error("Invalid published content.");
    // Older native installations cannot prove IoT verification; never serialize their dashboard definitions.
    const visible =
      selected === "portfolio" && runtimeEnvironment().IOT_PUBLIC_SQL_REVIEWED !== "true"
        ? records.filter(
            (record) => record.fields.portal !== "portfolio" || !record.fields.details.dashboard,
          )
        : records;
    return { state: "published", records: visible };
  } catch {
    return { state: "unavailable" };
  } finally {
    clearTimeout(timer);
    if (reader) {
      void reader.cancel().catch(() => undefined);
      try {
        reader.releaseLock();
      } catch {
        /* Cleanup is not publication evidence. */
      }
    } else if (response?.body) void response.body.cancel().catch(() => undefined);
    controller.abort();
    void cancelled.catch(() => undefined);
  }
}
