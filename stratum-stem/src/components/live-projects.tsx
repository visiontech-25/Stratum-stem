"use client";
import { useEffect, useState } from "react";
import { LiveDashboardView } from "./live-dashboard";
import { iotPublicReply, type IotPublicReply } from "@/lib/iot-public-contract";
import type { LiveDashboard } from "@/lib/live-dashboard-contract";

/** Approved public project metadata; excludes private IDs, broker settings, drafts and review evidence. */
export type PublicLiveProject = {
  slug: string;
  version: number;
  title: string;
  summary: string;
  limitations: string;
  dashboard: LiveDashboard;
};
/** Display one selected approved project at a time, with bounded same-origin reads and honest freshness.
 * @param projects At most100 published portfolio dashboards. A layout alone never unlocks its widgets.
 * @returns Project selection and verified live values; otherwise loading, waiting-for-upload, offline or unavailable.
 * @remarks Hidden/unmounted pages cancel reads; one completed request schedules the next after15 seconds, without overlap.
 */
export function LiveProjects({ projects }: { projects: PublicLiveProject[] }) {
  const [selected, setSelected] = useState(""),
    [reply, setReply] = useState<IotPublicReply | null>(null);
  const [now, setNow] = useState(0),
    [loading, setLoading] = useState(false);
  const project = projects.find((item) => item.slug === selected);
  useEffect(() => {
    if (!project) return;
    let disposed = false,
      pending: AbortController | null = null,
      next: ReturnType<typeof setTimeout> | null = null;
    let generation = 0;
    async function read() {
      if (disposed || pending || document.visibilityState !== "visible") return;
      const own = ++generation,
        controller = new AbortController();
      pending = controller;
      const deadline = setTimeout(() => controller.abort(), 30000);
      setLoading(true);
      const current = () =>
        !disposed &&
        own === generation &&
        !controller.signal.aborted &&
        document.visibilityState === "visible";
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      try {
        const response = await fetch(`/api/iot/${project!.slug}`, {
          cache: "no-store",
          credentials: "omit",
          redirect: "error",
          signal: controller.signal,
        });
        if (
          response.headers.get("content-type")?.split(";")[0] !== "application/json" ||
          !response.body
        )
          throw new Error("Unavailable.");
        reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        for (;;) {
          const part = await reader.read();
          if (!current()) return;
          if (part.done) break;
          size += part.value.byteLength;
          if (size > 16384) throw new Error("Unavailable.");
          chunks.push(part.value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        const received = iotPublicReply.parse(
          JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
        );
        if (
          response.status !== 200 ||
          received.slug !== project!.slug ||
          ("publicationVersion" in received && received.publicationVersion !== project!.version)
        )
          throw new Error("Unavailable.");
        if (current()) {
          setReply(received);
          setNow(Date.now());
        }
      } catch {
        if (!disposed && own === generation)
          setReply({ state: "unavailable", slug: project!.slug });
      } finally {
        clearTimeout(deadline);
        if (reader) {
          void reader.cancel().catch(() => undefined);
          try {
            reader.releaseLock();
          } catch {
            /* Already closed. */
          }
        }
        if (pending === controller) pending = null;
        if (!disposed && own === generation) {
          setLoading(false);
          next = setTimeout(() => void read(), 15000);
        }
      }
    }
    const visibility = () => {
      generation++;
      pending?.abort();
      pending = null;
      if (next) clearTimeout(next);
      next = null;
      setReply(null);
      setLoading(false);
      if (document.visibilityState === "visible") void read();
    };
    const tick = setInterval(() => setNow(Date.now()), 1000);
    document.addEventListener("visibilitychange", visibility);
    const initial = setTimeout(() => void read(), 0);
    return () => {
      disposed = true;
      generation++;
      pending?.abort();
      clearInterval(tick);
      clearTimeout(initial);
      if (next) clearTimeout(next);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [project]);
  if (!projects.length)
    return (
      <p className="inline-status" role="status">
        Waiting for upload. An approved project dashboard will appear here when it is ready.
      </p>
    );
  const current = reply?.slug === project?.slug ? reply : null;
  const live =
    current?.state === "live" &&
    now >= Date.parse(current.sample.observedAt) &&
    now - Date.parse(current.sample.observedAt) < 30000;
  const statusKind = live
    ? "live"
    : loading && !current
      ? "loading"
      : current?.state === "offline" || current?.state === "live"
        ? "offline"
        : current?.state === "unavailable"
          ? "unavailable"
          : "waiting";
  return (
    <div className="live-projects">
      <label className="live-project-picker">
        <span>Choose a project</span>
        <select
          value={selected}
          onChange={(event) => {
            setSelected(event.target.value);
            setReply(null);
            setLoading(false);
          }}
        >
          <option value="">Select a published project</option>
          {projects.map((item) => (
            <option key={item.slug} value={item.slug}>
              {item.title}
            </option>
          ))}
        </select>
      </label>
      {project && (
        <article className="public-card live-project-card" aria-busy={loading && !current}>
          <div className="live-project-header">
            <h3>{project.title}</h3>
            <p className="live-status" data-state={statusKind} role="status" aria-live="polite">
              {live
                ? "Live · verified project dashboard"
                : loading && !current
                  ? "Checking live availability…"
                  : current?.state === "offline" || current?.state === "live"
                    ? "Offline · waiting for a fresh upload."
                    : current?.state === "unavailable"
                      ? "Live dashboard unavailable. Please try again later."
                      : "Waiting for upload. This dashboard needs a verified connection and approved publication."}
            </p>
          </div>
          <p>{project.summary}</p>
          {live && current?.state === "live" && (
            <>
              <LiveDashboardView
                dashboard={project.dashboard}
                sample={current.sample}
                nowMs={now}
              />
              <p className="small-note live-observed">
                Observed{" "}
                <time dateTime={current.sample.observedAt}>
                  {new Date(current.sample.observedAt).toLocaleString()}
                </time>
                .
              </p>
            </>
          )}
          <p className="small-note live-limitations">{project.limitations}</p>
        </article>
      )}
    </div>
  );
}
