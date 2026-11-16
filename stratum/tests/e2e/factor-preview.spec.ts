import { expect, test } from "@playwright/test";

// Authored, NOT RUN. Disabled-preview coverage only: not enabled MFA, provider,
// rendered-selector, real-session or private authorization evidence.
for (const path of ["/mfa", "/sessions"]) {
  test(`${path} exposes no factor read or selection in the default-disabled preview`, async ({
    page,
  }) => {
    const operations: string[] = [];
    const external: string[] = [];
    const baseOrigin = new URL(test.info().project.use.baseURL as string).origin;
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.origin !== baseOrigin) external.push(url.origin);
      if (request.method() !== "GET" || url.pathname === "/auth/factors")
        operations.push(url.pathname);
    });
    await page.goto(path);
    await expect(page.getByRole("status")).toContainText(
      path === "/sessions"
        ? "Current private admission could not be confirmed"
        : "unconfigured preview",
    );
    await expect(page.locator("form, input, select")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Load / refresh enrolled authenticators" }),
    ).toHaveCount(0);
    await page.getByRole("link", { name: "Skip to content" }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main$/);
    await expect(page.locator("main#main")).toBeFocused();
    expect(operations).toEqual([]);
    expect(external).toEqual([]);
    expect(await page.context().cookies()).toEqual([]);
    expect(
      await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
    ).toEqual({ local: 0, session: 0 });
  });
}
