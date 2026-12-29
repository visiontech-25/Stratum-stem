import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { z } from "zod";
import { createHash } from "node:crypto";
import { readFoundationConfiguration } from "./configuration";
import {
  legalDocumentId,
  publicLegalDocument,
  publicLegalEnabled,
  publicLegalHistory,
  publicLegalVersion,
  type PublicLegalResult,
  type PublicLegalHistoryResult,
  type PublicLegalVersionResult,
} from "./public-legal-contract";

type Projection =
  { state: "disabled" } | { state: "unavailable" } | { state: "received"; payload: unknown };

/** Bounded transport for this module's three fixed customer-document RPCs; no arbitrary URL/table call.
 * @returns Untrusted payload, disabled or unavailable. Six-second/2MiB ceiling; no cookies or cache.
 */
async function projection(
  operation: "read_published_legal" | "read_legal_history" | "read_legal_version",
  args: object,
): Promise<Projection> {
  if (
    !publicLegalEnabled(runtimeEnvironment()) ||
    (operation !== "read_published_legal" &&
      runtimeEnvironment().PUBLIC_LEGAL_HISTORY_REVIEWED !== "true")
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
    () => rejectCancellation(new Error("Legal projection deadline.")),
    { once: true },
  );
  const wait = <T>(work: Promise<T>): Promise<T> => Promise.race([work, cancelled]);
  try {
    const foundation = readFoundationConfiguration(runtimeEnvironment());
    if (foundation.state !== "configured") return { state: "disabled" };
    const pending = fetch(`${foundation.supabaseUrl}/rest/v1/rpc/${operation}`, {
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
      body: JSON.stringify(args),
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
      throw new Error("Legal projection unavailable.");
    const declared = response.headers.get("content-length");
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 2097152))
      throw new Error("Legal projection too large.");
    reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const next = await wait(reader.read());
      if (controller.signal.aborted) throw new Error("Legal projection interrupted.");
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 2097152) throw new Error("Legal projection too large.");
      chunks.push(next.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return {
      state: "received",
      payload: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
    };
  } catch {
    return { state: "unavailable" };
  } finally {
    clearTimeout(timer);
    if (reader) {
      void reader.cancel().catch(() => undefined);
      try {
        reader.releaseLock();
      } catch {
        /* Stream cleanup is not publication evidence. */
      }
    } else if (response?.body) void response.body.cancel().catch(() => undefined);
    controller.abort();
    void cancelled.catch(() => undefined);
  }
}

function validDigest(document: z.infer<typeof publicLegalDocument>): boolean {
  return (
    Date.parse(document.effectiveAt) <= Date.now() &&
    createHash("sha256").update(document.body, "utf8").digest("hex") === document.digest
  );
}

/** Reads current effective customer documents using a fixed publishable-only RPC.
 * @returns Digest-checked current documents, honest empty, disabled or unavailable; never acceptance authority.
 * @remarks No Auth cookies, privileged credentials, raw HTML or cached legal text.
 */
export async function readPublishedLegal(): Promise<PublicLegalResult> {
  const result = await projection("read_published_legal", {});
  if (result.state !== "received") return result;
  try {
    const documents = z.array(publicLegalDocument).max(2).parse(result.payload);
    if (
      new Set(documents.map((document) => document.id)).size !== documents.length ||
      new Set(documents.map((document) => document.kind)).size !== documents.length ||
      documents.some((document) => !validDigest(document))
    )
      throw new Error("Invalid legal evidence.");
    return { state: "published", documents };
  } catch {
    return { state: "unavailable" };
  }
}

/** Lists up to 50 published customer versions, including retired documents, without private acceptance data.
 * @param kind Exact customer document kind; no staff audience is accepted.
 * @param before Canonical document ID cursor or null for the first page; never authority to private records.
 * @returns Strict bounded history and next cursor, disabled or unavailable; no automatic pagination.
 */
export async function readLegalHistory(
  kind: "terms" | "privacy",
  before: string | null,
): Promise<PublicLegalHistoryResult> {
  if (
    !["terms", "privacy"].includes(kind) ||
    (before !== null && !legalDocumentId.safeParse(before).success)
  )
    return { state: "unavailable" };
  const result = await projection("read_legal_history", { p_kind: kind, p_before: before });
  if (result.state !== "received") return result;
  try {
    const history = publicLegalHistory.parse(result.payload);
    if (
      new Set(history.documents.map((document) => document.id)).size !== history.documents.length ||
      history.documents.some(
        (document) =>
          document.kind !== kind ||
          document.id === before ||
          Date.parse(document.effectiveAt) > Date.now() ||
          (document.retiredAt !== null &&
            Date.parse(document.retiredAt) < Date.parse(document.effectiveAt)),
      ) ||
      (history.nextCursor !== null &&
        (history.documents.length !== 50 || history.nextCursor !== history.documents[49].id))
    )
      throw new Error("Invalid legal history.");
    return { state: "published", history };
  } catch {
    return { state: "unavailable" };
  }
}

/** Reads one previously published customer document, retaining exact content/digest after retirement.
 * @param kind Exact destination kind; mismatched kind/ID never renders as another document.
 * @param id Canonical immutable document ID, not a customer reference or bearer credential.
 * @returns Digest-checked document, known missing null, disabled or unavailable; never acceptance evidence.
 */
export async function readLegalVersion(
  kind: "terms" | "privacy",
  id: string,
): Promise<PublicLegalVersionResult> {
  if (!["terms", "privacy"].includes(kind) || !legalDocumentId.safeParse(id).success)
    return { state: "unavailable" };
  const result = await projection("read_legal_version", { p_kind: kind, p_id: id });
  if (result.state !== "received") return result;
  try {
    const document = publicLegalVersion.nullable().parse(result.payload);
    if (
      document &&
      (document.id !== id ||
        document.kind !== kind ||
        !validDigest(document) ||
        (document.retiredAt !== null &&
          Date.parse(document.retiredAt) < Date.parse(document.effectiveAt)))
    )
      throw new Error("Invalid legal version.");
    return { state: "published", document };
  } catch {
    return { state: "unavailable" };
  }
}
