import { expect, test } from "@playwright/test";

const pages = ["/", "/login"];

for (const path of pages) {
  test(`${path} withholds the WhatsApp widget until contact publication is enabled`, async ({
    page,
  }) => {
    await page.goto(path);
    const button = page.getByRole("button", {
      name: "Chat with us on WhatsApp (not available yet)",
    });
    await expect(button).toHaveCount(0);
    // Nothing is stored and no WhatsApp link exists until a real link is published.
    expect(
      await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
    ).toEqual({ local: 0, session: 0 });
    await expect(page.locator('a[href*="whatsapp"], a[href*="wa.me"]')).toHaveCount(0);
    await expect(page.locator("#whatsapp-widget-notice")).toHaveCount(0);
  });
}

test("saved visitor preferences cannot enable an unpublished WhatsApp widget", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() =>
    localStorage.setItem(
      "stratum-stem.whatsapp-widget.v1",
      JSON.stringify({ hidden: false, x: -24, y: -24 }),
    ),
  );
  await page.reload();
  await expect(page.getByRole("button", { name: /WhatsApp/ })).toHaveCount(0);
  await expect(page.locator('a[href*="whatsapp"], a[href*="wa.me"]')).toHaveCount(0);
});
