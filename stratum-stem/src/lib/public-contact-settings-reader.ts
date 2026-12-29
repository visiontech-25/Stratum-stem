import { runtimeEnvironment } from "@/lib/runtime-environment";
import "server-only";
import { cache } from "react";
import { readFoundationConfiguration } from "./configuration";
import {
  publicContactReceipt,
  publicContactSettingsEnabled,
  type PublicContactSettingsResult,
} from "./public-contact-settings-contract";

/** Reads only the fixed published contact snapshot with the public publishable key.
 * @returns Strict published/empty, disabled or unavailable; never private references or environment fallback.
 * @remarks React request memoization shares this read across layout/page only, not across visitors. The fixed
 * POST uses no cookies, redirect, private database credential or provider fetch; no-store, six-second total
 * deadline, streamed 32KiB bounds and fatal UTF-8 validation. Failure never activates old configured contacts.
 */
export const readPublishedContactSettings = cache(
  async (): Promise<PublicContactSettingsResult> => {
    if (!publicContactSettingsEnabled(runtimeEnvironment())) return { state: "disabled" };
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, response: Response | undefined;
    const controller = new AbortController(),
      timer = setTimeout(() => controller.abort(), 6000);
    let rejectCancellation!: (reason: Error) => void;
    const cancelled = new Promise<never>((_, reject) => {
      rejectCancellation = reject;
    });
    controller.signal.addEventListener(
      "abort",
      () => rejectCancellation(new Error("Contact projection deadline.")),
      { once: true },
    );
    const wait = <T>(work: Promise<T>): Promise<T> => Promise.race([work, cancelled]);
    try {
      const foundation = readFoundationConfiguration(runtimeEnvironment());
      if (foundation.state !== "configured") return { state: "disabled" };
      const pending = fetch(
        `${foundation.supabaseUrl}/rest/v1/rpc/read_published_contact_settings`,
        {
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
        },
      );
      void pending.then(
        (late) => {
          if (controller.signal.aborted && late.body)
            void late.body.cancel().catch(() => undefined);
        },
        () => undefined,
      );
      response = await wait(pending);
      if (
        response.status !== 200 ||
        response.headers.get("content-type")?.split(";")[0] !== "application/json" ||
        !response.body
      )
        throw new Error("Contact projection unavailable.");
      const declared = response.headers.get("content-length");
      if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 32768))
        throw new Error("Contact projection too large.");
      reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const next = await wait(reader.read());
        if (controller.signal.aborted) throw new Error("Contact projection interrupted.");
        if (next.done) break;
        size += next.value.byteLength;
        if (size > 32768) throw new Error("Contact projection too large.");
        chunks.push(next.value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return publicContactReceipt.parse(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      );
    } catch {
      return { state: "unavailable" };
    } finally {
      clearTimeout(timer);
      if (reader) {
        void reader.cancel().catch(() => undefined);
        try {
          reader.releaseLock();
        } catch {
          /* Cleanup cannot establish publication. */
        }
      } else if (response?.body) void response.body.cancel().catch(() => undefined);
      controller.abort();
      void cancelled.catch(() => undefined);
    }
  },
);
