import { expect, test } from "@playwright/test";

for (const path of ["/login", "/register", "/account", "/auth/continue"]) {
  test(`${path} has a noninteractive full-document watermark without enabling accounts`, async ({
    page,
  }) => {
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.evaluate((scheme) => {
        document.documentElement.dataset.theme = scheme;
      }, colorScheme);
      await page.goto(path);
      const drawing = await page.locator("body").evaluate((element) => {
        const style = getComputedStyle(element, "::before");
        return {
          mask: style.maskImage,
          repeat: style.maskRepeat,
          opacity: Number(style.opacity),
          events: style.pointerEvents,
          layer: style.zIndex,
          inset: style.inset,
          height: element.getBoundingClientRect().height,
          viewport: window.innerHeight,
        };
      });
      expect(drawing.mask).toContain("/brand/engineering-watermark.svg");
      expect(drawing).toMatchObject({
        repeat: "repeat",
        opacity: 0.1,
        events: "none",
        layer: "-1",
        inset: "0px",
      });
      expect(drawing.height).toBeGreaterThanOrEqual(drawing.viewport);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await expect(page.locator("form")).toHaveCount(
        path === "/login" || path === "/register" ? 1 : 0,
      );
      expect(await page.context().cookies()).toEqual([]);
    }
  });
}
