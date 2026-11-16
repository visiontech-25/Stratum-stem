import { describe, expect, it } from "vitest";
import { liveDashboard, liveSample, liveWidgetValue } from "./live-dashboard-contract";
import { contentPublicFields } from "./public-content-contract";

const configuration = {
  buckets: [{ key: "rig", label: "Workshop rig" }],
  widgets: [
    {
      key: "measurement",
      label: "Measurement",
      bucket: "rig",
      metric: "reading",
      display: "gauge",
      unit: "V",
      minimum: 0,
      maximum: 5,
    },
  ],
};
const widget = liveDashboard.parse(configuration).widgets[0];
const now = Date.parse("2026-11-13T12:00:00Z");
const sample = liveSample.parse({
  observedAt: "2026-11-13T11:59:59Z",
  sequence: 1,
  values: { rig: { reading: 0 } },
});

describe("the published live showcase boundary", () => {
  it("accepts actual zero while missing, stale, future and disconnected data stay unavailable", () => {
    expect(liveWidgetValue(widget, sample, now)).toBe(0);
    expect(liveWidgetValue(widget, { ...sample, values: {} }, now)).toBeNull();
    expect(liveWidgetValue(widget, sample, now + 29000)).toBeNull();
    expect(liveWidgetValue(widget, sample, now - 2000)).toBeNull();
    expect(liveWidgetValue(widget, null, now)).toBeNull();
    expect(liveWidgetValue(widget, sample, NaN)).toBeNull();
    expect(
      liveWidgetValue(
        { ...widget, bucket: "constructor", metric: "length" },
        { ...sample, values: {} },
        now,
      ),
    ).toBeNull();
  });
  it("rejects mismatched types and values outside the declared gauge range", () => {
    expect(
      liveWidgetValue(widget, { ...sample, values: { rig: { reading: true } } }, now),
    ).toBeNull();
    expect(liveWidgetValue(widget, { ...sample, values: { rig: { reading: 6 } } }, now)).toBeNull();
    expect(liveSample.safeParse({ ...sample, values: { rig: { reading: "5" } } }).success).toBe(
      false,
    );
    expect(liveSample.safeParse({ ...sample, credentials: "not-allowed" }).success).toBe(false);
  });
  it("rejects orphan, duplicate, ambiguous and unbounded widget definitions", () => {
    expect(
      liveDashboard.safeParse({ ...configuration, buckets: [{ key: "other", label: "Other" }] })
        .success,
    ).toBe(false);
    expect(liveDashboard.safeParse({ ...configuration, widgets: [widget, widget] }).success).toBe(
      false,
    );
    expect(
      liveDashboard.safeParse({
        ...configuration,
        widgets: [
          widget,
          { ...widget, key: "status", display: "status", unit: "", minimum: null, maximum: null },
        ],
      }).success,
    ).toBe(false);
    expect(
      liveDashboard.safeParse({ ...configuration, widgets: [{ ...widget, maximum: 0 }] }).success,
    ).toBe(false);
    expect(
      liveDashboard.safeParse({ ...configuration, widgets: [{ ...widget, metric: "private/#" }] })
        .success,
    ).toBe(false);
  });
  it("supports multiple reviewed project slugs and keeps dashboards separate from simulations", () => {
    const content = {
      portal: "portfolio",
      slug: "live-demo",
      title: "Live",
      summary: "Reviewed rig",
      body: "Actual observations",
      position: 0,
      details: { tags: [], limitations: "Supervised only", dashboard: configuration },
    };
    expect(contentPublicFields.safeParse(content).success).toBe(true);
    expect(contentPublicFields.safeParse({ ...content, slug: "customer-device" }).success).toBe(
      true,
    );
    expect(
      contentPublicFields.safeParse({
        ...content,
        details: {
          ...content.details,
          simulation: { projectUrl: "https://wokwi.com/projects/123", limitations: "Simulation" },
        },
      }).success,
    ).toBe(false);
    expect(liveDashboard.safeParse({ ...configuration, password: "not-allowed" }).success).toBe(
      false,
    );
  });
});
