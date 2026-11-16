import { expect, test } from "@playwright/test";

// Authored, NOT RUN. Actual decoding, responsive/theme/focus and cookie evidence
// requires the deferred full campaign and inspection of its browser captures.
for (const path of ["/login", "/setup", "/mfa", "/sessions"]) {
  test(`${path} retains readable private controls at narrow width and zoom-equivalent width`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 740 });
    await page.goto(path);
    for (const width of [320, 200]) {
      await page.setViewportSize({ width, height: 740 });
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        const protectedPage = path === "/setup" || path === "/sessions";
        const brand = await page.locator(protectedPage ? "h1" : ".brand").boundingBox();
        expect(brand).not.toBeNull();
        expect(brand!.x).toBeGreaterThanOrEqual(16);
        expect(brand!.x + brand!.width).toBeLessThanOrEqual(width - 16);
        if (protectedPage) {
          await expect(
            page.getByRole("heading", { name: "Private access unavailable" }),
          ).toBeVisible();
          await expect(page.locator("form, input, nav")).toHaveCount(0);
        } else
          expect(
            await page
              .locator(".brand-symbol")
              .evaluate((element) => getComputedStyle(element).width),
          ).toBe("48px");
        for (const button of await page.locator(".button").all()) {
          const box = await button.boundingBox();
          expect(box).not.toBeNull();
          expect(box!.height).toBeGreaterThanOrEqual(44);
          expect(box!.x).toBeGreaterThanOrEqual(16);
          expect(box!.x + box!.width).toBeLessThanOrEqual(width - 16);
        }
      }
    }
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
    const focus = await page.getByRole("link", { name: "Skip to content" }).evaluate((element) => {
      const style = getComputedStyle(element);
      return { width: style.outlineWidth, style: style.outlineStyle };
    });
    expect(focus).toEqual({ width: "3px", style: "solid" });
    await page.keyboard.press("Enter");
    await expect(page.locator("main#main")).toBeFocused();
    const mainFocus = await page.locator("main#main").evaluate((element) => {
      const style = getComputedStyle(element);
      return { width: style.outlineWidth, style: style.outlineStyle };
    });
    expect(mainFocus).toEqual({ width: "3px", style: "solid" });
    expect(await page.context().cookies()).toEqual([]);
  });
}

test("organisation icons are local metadata assets and decode in the browser", async ({
  page,
  request,
}) => {
  await page.goto("/login");
  for (const [selector, pathname] of [
    ['link[rel="icon"]', "/favicon.ico"],
    ['link[rel="icon"]', "/icon.png"],
    ['link[rel="apple-touch-icon"]', "/apple-icon.png"],
  ]) {
    const links = await page
      .locator(selector)
      .evaluateAll((elements) => elements.map((element) => (element as HTMLLinkElement).href));
    const href = links.find((value) => new URL(value).pathname === pathname);
    expect(href).toBeDefined();
    expect(new URL(href!).origin).toBe(new URL(page.url()).origin);
    const response = await request.get(href!);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toMatch(/^image\//);
    expect(response.headers()["set-cookie"]).toBeUndefined();
    expect(
      await page.evaluate(async (src) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        return image.naturalWidth > 0 && image.naturalHeight > 0;
      }, href!),
    ).toBe(true);
  }
});

for (const [path, message] of [
  ["/mfa", "No Auth, MFA or sign-out request is available"],
  ["/sessions", "Current private admission could not be confirmed"],
]) {
  test(`${path} does not activate private operations for a visual preview`, async ({ page }) => {
    const submissions: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "GET") submissions.push(request.method());
    });
    await page.goto(path);
    await expect(page.getByRole("status")).toContainText(message);
    await expect(page.locator("form, input")).toHaveCount(0);
    await page.keyboard.press("Enter");
    expect(submissions).toEqual([]);
    expect(await page.context().cookies()).toEqual([]);
    expect(
      await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
    ).toEqual({ local: 0, session: 0 });
  });
}
