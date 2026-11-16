import { liveDashboard, type LiveDashboard } from "@/lib/live-dashboard-contract";

/** Parse the finite admin form; blank rows are omitted and partial rows fail validation.
 * @param data Native portfolio form fields; at most four buckets and twelve widgets are inspected.
 * @returns Validated public layout, or undefined when explicitly omitted. Throws on malformed definitions.
 */
export function readLiveDashboardForm(data: FormData): LiveDashboard | undefined {
  if (data.get("dashboard") !== "enabled") return undefined;
  const value = (name: string) => String(data.get(name) ?? "").trim();
  const numeric = (name: string) => (value(name) === "" ? null : Number(value(name)));
  const buckets = Array.from({ length: 4 }, (_, index) => ({
    key: value(`bucket-${index}-key`),
    label: value(`bucket-${index}-label`),
  })).filter((bucket) => bucket.key || bucket.label);
  const widgets = Array.from({ length: 12 }, (_, index) => {
    const prefix = `widget-${index}-`;
    return {
      key: value(prefix + "key"),
      label: value(prefix + "label"),
      bucket: value(prefix + "bucket"),
      metric: value(prefix + "metric"),
      display: value(prefix + "display"),
      unit: value(prefix + "unit"),
      minimum: numeric(prefix + "minimum"),
      maximum: numeric(prefix + "maximum"),
    };
  }).filter(
    (widget) =>
      widget.key ||
      widget.label ||
      widget.bucket ||
      widget.metric ||
      widget.display ||
      widget.unit ||
      widget.minimum !== null ||
      widget.maximum !== null,
  );
  return liveDashboard.parse({ buckets, widgets });
}

/** Uncontrolled fields inside the existing private form, so its expiry/hide cleanup clears every value.
 * @param dashboard Validated stored layout, or undefined for an empty draft; no telemetry or credentials.
 * @returns Accessible bounded bucket/widget inputs, saved through the existing versioned content authority.
 */
export function LiveDashboardFields({ dashboard }: { dashboard?: LiveDashboard }) {
  return (
    <fieldset>
      <legend>Live showcase dashboard</legend>
      <p>
        Use a different case-study slug for each project. Visitors see approved, verified
        dashboards; editing stays here. Choose measurements when your rig is ready. These fields
        contain public labels and metric names only.
      </p>
      <label>
        Include dashboard
        <select name="dashboard" defaultValue={dashboard ? "enabled" : ""}>
          <option value="">No dashboard in this draft</option>
          <option value="enabled">Include configured dashboard</option>
        </select>
      </label>
      <p>
        Up to four buckets group up to twelve widgets. Keys use lowercase letters, digits and
        underscores, starting with a letter. Use the same bucket and metric keys in device
        telemetry. Leave unused rows completely blank.
      </p>
      {Array.from({ length: 4 }, (_, index) => (
        <details key={index}>
          <summary>
            Bucket {index + 1}
            {dashboard?.buckets[index] ? `: ${dashboard.buckets[index].label}` : ""}
          </summary>
          <label>
            Bucket key
            <input
              name={`bucket-${index}-key`}
              maxLength={32}
              defaultValue={dashboard?.buckets[index]?.key ?? ""}
            />
          </label>
          <label>
            Bucket label
            <input
              name={`bucket-${index}-label`}
              maxLength={60}
              defaultValue={dashboard?.buckets[index]?.label ?? ""}
            />
          </label>
        </details>
      ))}
      {Array.from({ length: 12 }, (_, index) => {
        const widget = dashboard?.widgets[index],
          prefix = `widget-${index}-`;
        return (
          <details key={index}>
            <summary>
              Widget {index + 1}
              {widget ? `: ${widget.label}` : ""}
            </summary>
            <label>
              Widget key
              <input name={prefix + "key"} maxLength={32} defaultValue={widget?.key ?? ""} />
            </label>
            <label>
              Public label
              <input name={prefix + "label"} maxLength={60} defaultValue={widget?.label ?? ""} />
            </label>
            <label>
              Bucket key
              <input name={prefix + "bucket"} maxLength={32} defaultValue={widget?.bucket ?? ""} />
            </label>
            <label>
              Metric key
              <input name={prefix + "metric"} maxLength={32} defaultValue={widget?.metric ?? ""} />
            </label>
            <label>
              Display
              <select name={prefix + "display"} defaultValue={widget?.display ?? ""}>
                <option value="">Unused row</option>
                <option value="value">Number</option>
                <option value="gauge">Gauge</option>
                <option value="status">On/off status</option>
              </select>
            </label>
            <label>
              Unit (blank for status)
              <input name={prefix + "unit"} maxLength={12} defaultValue={widget?.unit ?? ""} />
            </label>
            <label>
              Gauge minimum (gauge only)
              <input
                name={prefix + "minimum"}
                type="number"
                step="any"
                min={-1e9}
                max={1e9}
                defaultValue={widget?.minimum ?? ""}
              />
            </label>
            <label>
              Gauge maximum (gauge only)
              <input
                name={prefix + "maximum"}
                type="number"
                step="any"
                min={-1e9}
                max={1e9}
                defaultValue={widget?.maximum ?? ""}
              />
            </label>
          </details>
        );
      })}
      <p>
        Number and gauge displays require numeric telemetry; status requires true or false. Gauge
        bounds must increase. Temperature, humidity, tank level and battery can use the same
        number/gauge displays with their actual units. Controls remain unavailable until the
        physical rig and backend safety checks are ready.
      </p>
    </fieldset>
  );
}
