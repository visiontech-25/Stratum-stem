import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("./configuration", () => ({
  readFoundationConfiguration: () => ({
    state: "configured",
    supabaseUrl: "https://test.example.com",
    publishableKey: "synthetic-public-key",
  }),
}));
import { readPublishedContent } from "./public-content-reader";

const project = {
  publicId: "11111111-1111-4111-8111-111111111111",
  version: 3,
  fields: {
    portal: "portfolio",
    slug: "project-one",
    title: "Project one",
    summary: "Reviewed project",
    body: "Project details",
    position: 0,
    details: {
      tags: [],
      limitations: "Test fixture only",
      dashboard: {
        buckets: [{ key: "room", label: "Room" }],
        widgets: [
          {
            key: "temperature",
            label: "Temperature",
            bucket: "room",
            metric: "temperature",
            display: "value",
            unit: "C",
            minimum: null,
            maximum: null,
          },
        ],
      },
    },
  },
};
beforeEach(() => {
  for (const name of [
    "PUBLIC_CONTENT_READ_REVIEWED",
    "PUBLIC_CONTENT_SQL_REVIEWED",
    "PUBLIC_PORTFOLIO_MEDIA_SQL_REVIEWED",
  ])
    vi.stubEnv(name, "true");
  vi.stubEnv("IOT_PUBLIC_SQL_REVIEWED", "");
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async () => Response.json([project])),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
describe("IoT public catalogue installation boundary", () => {
  it("withholds dashboard definitions until the native verification filter is reviewed", async () => {
    expect(await readPublishedContent("portfolio")).toEqual({ state: "published", records: [] });
  });
  it("accepts the published native projection only after its filter review", async () => {
    vi.stubEnv("IOT_PUBLIC_SQL_REVIEWED", "true");
    expect(await readPublishedContent("portfolio")).toEqual({
      state: "published",
      records: [project],
    });
  });
  it("keeps ordinary approved case studies available without an IoT installation", async () => {
    const ordinary = {
      ...project,
      fields: { ...project.fields, details: { tags: [], limitations: "Reviewed case study" } },
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json([ordinary])));
    expect(await readPublishedContent("portfolio")).toEqual({
      state: "published",
      records: [ordinary],
    });
  });
  it("supports multiple independently published project slugs", async () => {
    vi.stubEnv("IOT_PUBLIC_SQL_REVIEWED", "true");
    const second = {
      ...project,
      publicId: "22222222-2222-4222-8222-222222222222",
      fields: { ...project.fields, slug: "project-two", title: "Project two", position: 1 },
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json([project, second])));
    expect(await readPublishedContent("portfolio")).toEqual({
      state: "published",
      records: [project, second],
    });
  });
  it("withholds only dashboard records in a mixed catalogue before native review", async () => {
    const ordinary = {
      ...project,
      publicId: "22222222-2222-4222-8222-222222222222",
      fields: {
        ...project.fields,
        slug: "case-study",
        position: 1,
        details: { tags: [], limitations: "Case study" },
      },
    };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json([project, ordinary])));
    expect(await readPublishedContent("portfolio")).toEqual({
      state: "published",
      records: [ordinary],
    });
  });
  it("returns no records when the native feed fails, even after review", async () => {
    vi.stubEnv("IOT_PUBLIC_SQL_REVIEWED", "true");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json([project], { status: 503 })));
    expect(await readPublishedContent("portfolio")).toEqual({ state: "unavailable" });
  });
});
