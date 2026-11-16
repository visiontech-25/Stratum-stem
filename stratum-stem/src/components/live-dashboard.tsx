import {
  liveWidgetValue,
  type LiveDashboard,
  type LiveSample,
} from "@/lib/live-dashboard-contract";

/** Read-only presentation of the published showcase; never opens a connection or issues a command.
 * @param dashboard Validated published layout; no draft, private evidence or credentials.
 * @param sample Validated observation, or null when disconnected/unavailable.
 * @param nowMs Current UTC milliseconds supplied by the connection owner, refreshed while connected.
 * @returns Accessible grouped widgets; absent/stale/invalid readings have no fabricated numeric value.
 */
export function LiveDashboardView({
  dashboard,
  sample,
  nowMs,
}: {
  dashboard: LiveDashboard;
  sample: LiveSample | null;
  nowMs: number;
}) {
  return (
    <div>
      {dashboard.buckets.map((bucket) => (
        <section key={bucket.key} aria-label={bucket.label}>
          <h3>{bucket.label}</h3>
          <div className="landing-grid landing-grid-three">
            {dashboard.widgets
              .filter((widget) => widget.bucket === bucket.key)
              .map((widget) => {
                const value = liveWidgetValue(widget, sample, nowMs);
                return (
                  <article key={widget.key} className="public-card">
                    <h4>{widget.label}</h4>
                    {value === null ? (
                      <p>Reading unavailable</p>
                    ) : (
                      <p>
                        <strong>
                          {typeof value === "boolean" ? (value ? "On" : "Off") : String(value)}
                        </strong>
                        {widget.unit && ` ${widget.unit}`}
                      </p>
                    )}
                    {widget.display === "gauge" && typeof value === "number" && (
                      <meter
                        aria-label={widget.label}
                        min={widget.minimum!}
                        max={widget.maximum!}
                        value={value}
                      >
                        {value} {widget.unit}
                      </meter>
                    )}
                    {widget.display === "gauge" && (
                      <p>
                        Range: {widget.minimum}–{widget.maximum} {widget.unit}
                      </p>
                    )}
                  </article>
                );
              })}
          </div>
        </section>
      ))}
    </div>
  );
}
