import { describe, expect, it } from "vitest";
import { staffFactorProjection } from "./staff-factor-contract";

// Authored, NOT RUN. Projection parsing is not Auth ownership or factor provenance.
const id = "10000000-0000-4000-8000-000000000001";

describe("minimal staff own-factor projection", () => {
  it("permits zero to ten unique canonical IDs with no provider metadata", () => {
    expect(staffFactorProjection.parse({ factors: [] })).toEqual({ factors: [] });
    expect(staffFactorProjection.parse({ factors: [{ id }] })).toEqual({ factors: [{ id }] });
  });
  it.each([
    { factors: [{ id }, { id }] },
    { factors: [{ id: "invalid" }] },
    { factors: [{ id, friendly_name: "private name" }] },
    { factors: [{ id, secret: "synthetic secret" }] },
    { factors: [], userId: id },
    { factors: [], challengeId: id },
    { factors: Array.from({ length: 11 }, () => ({ id })) },
  ])("rejects invalid, duplicate, excess or extra-field projections (%#)", (value) => {
    expect(staffFactorProjection.safeParse(value).success).toBe(false);
  });
});
