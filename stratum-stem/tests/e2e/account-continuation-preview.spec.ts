import { expect, test } from "@playwright/test";

// Authored, NOT RUN. Default-disabled local setup only, not enabled continuation,
// provider/cookie integration or a complete accessibility/security assessment.
for (const colorScheme of ["light", "dark"] as const) {
  test(`continuation setup stays explicit and inactive in ${colorScheme} mode`, async ({
    page,
    baseURL,
  }) => {
    const operations: string[] = [];
    const origin = new URL(baseURL!).origin;
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.origin !== origin ||
        request.method() !== "GET" ||
        url.pathname.startsWith("/api/account/") ||
        url.pathname === "/auth/callback"
      )
        operations.push(`${request.method()} ${url.pathname}`); // No query strings, codes or payloads retained.
    });
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.goto("/auth/continue");
    await expect(
      page.getByRole("heading", { name: "Continue in the browser where you started." }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Account continuation", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("status")).toContainText("Authentication is not enabled.");
    await expect(page.getByRole("button", { name: "Continue sign-in" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "View account setup status" })).toHaveCount(0);
    await expect(page.locator("form, input, iframe")).toHaveCount(0);
    await expect(
      page.getByText("Optional consent stays independent and default off.", { exact: false }),
    ).toBeVisible();
    const robots = page.locator('meta[name="robots"]');
    await expect(robots).toHaveAttribute("content", /noindex/);
    await expect(robots).toHaveAttribute("content", /nofollow/);
    await expect(robots).toHaveAttribute("content", /nocache/);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
    await page.keyboard.press("Enter");
    expect(new URL(page.url()).hash).toBe("#main");
    expect(new URL(page.url()).pathname).toBe("/auth/continue");
    await expect(page.getByRole("link", { name: "Stratum Stem home" })).toHaveAttribute(
      "href",
      "/",
    );
    expect(operations).toEqual([]);
    expect(await page.context().cookies()).toEqual([]);
    expect(
      await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
    ).toEqual({ local: 0, session: 0 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  });
}
