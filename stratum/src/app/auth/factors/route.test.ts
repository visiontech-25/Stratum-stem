import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const seams = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/lib/staff-http", () => ({ staffPost: seams.post }));
import * as route from "./route";

// Authored, NOT RUN. A mocked dispatch is not a Next server or authorization check.
describe("fixed POST-only factor route", () => {
  it("dispatches only the fixed factors action in dynamic Node runtime", () => {
    const request = new NextRequest("https://staff.example.invalid/auth/factors", {
      method: "POST",
    });
    const response = new Response("synthetic-dispatch-only");
    seams.post.mockReturnValueOnce(response);
    expect(route.POST(request)).toBe(response);
    expect(seams.post).toHaveBeenCalledExactlyOnceWith(request, "factors");
    expect(route.runtime).toBe("nodejs");
    expect(route.dynamic).toBe("force-dynamic");
    expect(Object.hasOwn(route, "GET")).toBe(false);
  });
});
