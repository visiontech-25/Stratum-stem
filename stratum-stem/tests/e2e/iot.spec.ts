import { expect, test } from "@playwright/test";

test("unconfigured projects wait for upload without opening a broker or exposing setup", async ({
  page,
}, testInfo) => {
  const brokerRequests: string[] = [],
    errors: string[] = [];
  page.on("websocket", (socket) => brokerRequests.push(new URL(socket.url()).protocol));
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/demo#live");
  await expect(
    page.getByRole("heading", { name: "Verified project dashboards", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Waiting for upload. An approved project dashboard will appear here when it is ready.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: /save.*connection|verify fresh/i })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  expect(brokerRequests).toEqual([]);
  expect(errors).toEqual([]);
  await page.screenshot({
    path: testInfo.outputPath("iot-waiting.png"),
    fullPage: true,
    animations: "disabled",
  });
});
