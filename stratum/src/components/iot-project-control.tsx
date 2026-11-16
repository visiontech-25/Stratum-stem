"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { z } from "zod";
import { iotAdminReply, iotAdminRecord, iotInput } from "@/lib/iot-contract";
import { staffBoundedJson } from "@/lib/staff-browser-http";

const prepared = z.strictObject({
  state: z.literal("prepared"),
  csrf: z.string().regex(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/),
});
const factorsReply = z.strictObject({
  state: z.literal("factors"),
  factors: z.array(z.strictObject({ id: z.string().uuid() })).max(10),
});
type Record = z.infer<typeof iotAdminRecord>;
/** Private connection editor for the selected saved portfolio dashboard.
 * @param projectId Existing private record UUID, selected through the admitted content editor.
 * @param enabled Server runtime availability; native authority is checked on every request.
 * @returns Explicit read/configure/verify/disable controls. Credentials clear on dispatch, hiding, expiry and unmount.
 */
export function IotProjectControl({ projectId, enabled }: { projectId: string; enabled: boolean }) {
  const [record, setRecord] = useState<Record | null>(null),
    [factors, setFactors] = useState<{ id: string }[]>([]);
  const [busy, setBusy] = useState(false),
    [unknown, setUnknown] = useState(false);
  const [message, setMessage] = useState("Read this project’s connection settings to begin.");
  const form = useRef<HTMLFormElement>(null),
    region = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | null>(null),
    generation = useRef(0),
    expires = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function clear() {
    generation.current++;
    pending.current?.abort();
    pending.current = null;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    expires.current = 0;
    form.current?.reset();
    if (region.current) region.current.hidden = true;
    setRecord(null);
    setFactors([]);
    setBusy(false);
  }
  useEffect(() => {
    const node = region.current,
      fields = form.current,
      requests = generation;
    const hidden = () => {
      if (document.visibilityState !== "visible") clear();
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) clear();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", clear);
    window.addEventListener("pageshow", restored);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("pageshow", restored);
      requests.current++;
      pending.current?.abort();
      if (timer.current) clearTimeout(timer.current);
      fields?.reset();
      if (node) node.hidden = true;
    };
  }, []);
  async function perform(
    action: "read" | "factors" | "change",
    command?: z.infer<typeof iotInput>,
    code = "",
    factor = "",
  ) {
    if (
      !enabled ||
      pending.current ||
      document.visibilityState !== "visible" ||
      (action === "change" && (unknown || expires.current <= Date.now()))
    )
      return;
    const controller = new AbortController(),
      own = ++generation.current;
    pending.current = controller;
    setBusy(true);
    const deadline = setTimeout(() => controller.abort(), 30000);
    let dispatched = false;
    const current = () =>
      own === generation.current &&
      !controller.signal.aborted &&
      document.visibilityState === "visible";
    form.current?.reset();
    try {
      const ready = await staffBoundedJson("/api/iot", { method: "GET" }, controller.signal);
      if (!current() || ready.status !== 200) throw new Error("Unavailable.");
      const fields = new URLSearchParams({ csrf: prepared.parse(ready.body).csrf, action });
      if (command) {
        fields.set("command", JSON.stringify(command));
        fields.set("code", code);
        fields.set("factor_id", factor);
      } else fields.set("id", projectId);
      dispatched = action === "change";
      if (dispatched) setUnknown(true);
      const response = await staffBoundedJson(
        "/api/iot",
        { method: "POST", body: fields },
        controller.signal,
      );
      if (!current()) return;
      if (action === "factors") {
        if (response.status !== 200) throw new Error("Unavailable.");
        setFactors(factorsReply.parse(response.body).factors);
        setMessage("Choose your own factor and enter a fresh code for one change.");
        return;
      }
      const reply = iotAdminReply.parse(response.body);
      if (reply.state === "unknown") {
        setMessage(
          "The change outcome is unknown. Read the stored connection before doing anything else.",
        );
        return;
      }
      if (reply.state === "denied") {
        if (dispatched) setUnknown(false);
        throw new Error("Unavailable.");
      }
      if (
        response.status !== 200 ||
        reply.record.id !== projectId ||
        reply.state !== (action === "read" ? "record" : "committed") ||
        (command && reply.record.version !== command.version + 1)
      )
        throw new Error("Unavailable.");
      setRecord(reply.record);
      setUnknown(false);
      expires.current = Date.now() + 300000;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(clear, 300000);
      if (region.current) region.current.hidden = false;
      setMessage(
        reply.state === "committed"
          ? "Change saved. A verified connection still needs an approved, published dashboard before visitors can see readings."
          : "Stored connection read. The password is never returned; enter credentials only when replacing the connection.",
      );
    } catch {
      if (own === generation.current)
        setMessage(
          dispatched
            ? "The result could not be confirmed. Read the stored settings before another change."
            : "The request could not be completed. Check access, configuration and, for verification, a fresh device upload.",
        );
    } finally {
      clearTimeout(deadline);
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!record) return;
    const data = new FormData(event.currentTarget),
      get = (name: string) => String(data.get(name) ?? "");
    const button = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    try {
      const kind = button?.value;
      const input = iotInput.parse({
        kind,
        id: projectId,
        version: record.version,
        reviewReference: get("reviewReference").trim(),
        ...(kind === "configure"
          ? {
              connection: {
                endpoint: get("endpoint").trim(),
                topic: get("topic").trim(),
                username: get("username"),
                password: get("password"),
              },
            }
          : {}),
      });
      void perform("change", input, get("code"), get("factor"));
    } catch {
      setMessage(
        "Enter a secure broker URL, exact topic and complete credentials when configuring, plus a review reference and own authenticator code.",
      );
    }
  }
  return (
    <section className="staff-panel" aria-label="Project MQTT connection">
      <h3>Project MQTT connection</h3>
      <p>
        Connect this project’s telemetry topic. Buckets and widget keys come from its saved
        dashboard above.
      </p>
      {!enabled && (
        <p role="note">
          IoT runtime setup is pending. Connection inputs remain disabled until setup is reviewed.
        </p>
      )}
      <p role="status" aria-live="polite">
        {message}
      </p>
      <button type="button" disabled={!enabled || busy} onClick={() => void perform("read")}>
        Read connection settings
      </button>
      <div ref={region} hidden={!record}>
        {record && (
          <>
            <p>
              {record.verified
                ? "Connection verified for this layout"
                : record.configured
                  ? "Waiting for a verified data upload"
                  : "No connection configured"}{" "}
              · Version {record.version}
            </p>
            <p>
              Broker: {record.endpoint ?? "Not configured"} · Topic:{" "}
              {record.topic ?? "Not configured"}
            </p>
            <button
              type="button"
              disabled={!enabled || busy || unknown}
              onClick={() => void perform("factors")}
            >
              Load my authenticator
            </button>
            <form ref={form} onSubmit={submit} autoComplete="off">
              <fieldset disabled={!enabled || busy || unknown}>
                <legend>Private broker settings</legend>
                <label>
                  Secure MQTT URL
                  <input
                    name="endpoint"
                    type="url"
                    maxLength={300}
                    placeholder="wss://your-cluster.hivemq.cloud:8884/mqtt"
                  />
                </label>
                <p>
                  Use the exact URL from your broker: WSS on port 8884 with /mqtt, or MQTT over TLS
                  on port 8883.
                </p>
                <label>
                  Telemetry topic
                  <input name="topic" maxLength={200} placeholder="your-project/readings" />
                </label>
                <label>
                  Read-only broker username
                  <input name="username" maxLength={128} autoComplete="off" />
                </label>
                <label>
                  Broker password
                  <input
                    name="password"
                    type="password"
                    maxLength={256}
                    autoComplete="new-password"
                  />
                </label>
                <p>
                  Use an account restricted by the broker to subscribing to this exact topic. Device
                  publishing uses a separate device account.
                </p>
                <label>
                  Review reference
                  <input name="reviewReference" maxLength={200} required />
                </label>
                <label>
                  Own authenticator
                  <select name="factor" required defaultValue="">
                    <option value="">Choose your factor</option>
                    {factors.map((factor) => (
                      <option key={factor.id} value={factor.id}>
                        {factor.id}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Authenticator code
                  <input
                    name="code"
                    type="password"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    required
                    autoComplete="off"
                  />
                </label>
                <div className="staff-actions">
                  <button type="submit" value="configure">
                    Save or replace connection
                  </button>
                  <button type="submit" value="verify" disabled={!record.configured}>
                    Verify fresh device upload
                  </button>
                  <button type="submit" value="disable" disabled={!record.configured}>
                    Disable public readings
                  </button>
                </div>
              </fieldset>
            </form>
            <p>
              Saving a replacement clears verification. Verify a real fresh upload, then approve and
              publish the dashboard through the content controls.
            </p>
          </>
        )}
      </div>
    </section>
  );
}
