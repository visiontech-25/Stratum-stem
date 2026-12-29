/** Browser layout and CSP verification with a simulated provider; never signs into live Supabase. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { completeOwnerCaptcha } from "./owner-captcha.mjs";

const require = createRequire(
  new URL("../stratum/package.json", import.meta.url),
);
const { chromium } = require("@playwright/test");

test("browser check works at desktop and phone widths without CSP errors or credential fields", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (/Content Security Policy|Refused to/.test(message.text()))
        errors.push(message.text());
    });
    await page.route("https://challenges.cloudflare.com/**", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: `window.turnstile = { render(selector, options) {
        const button = document.createElement("button");
        button.textContent = "Complete simulated security check";
        button.onclick = () => options.callback("synthetic-browser-token");
        document.querySelector(selector).appendChild(button);
      }}; window.ownerCaptchaReady();`,
      }),
    );
    const token = await completeOwnerCaptcha({
      siteKey: "synthetic-public-site-key",
      openBrowser: async (url) => {
        await page.goto(url);
        await page
          .getByRole("button", { name: "Complete simulated security check" })
          .waitFor();
        assert.equal(await page.locator('input[type="password"]').count(), 0);
        for (const [label, width, height] of [
          ["desktop", 1440, 900],
          ["phone", 375, 812],
        ]) {
          await page.setViewportSize({ width, height });
          assert.ok(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= window.innerWidth,
            ),
          );
          await page.screenshot({
            path: resolve(`.work/owner-captcha-${label}.png`),
            fullPage: true,
          });
        }
        await page
          .getByRole("button", { name: "Complete simulated security check" })
          .click();
      },
    });
    assert.equal(token, "synthetic-browser-token");
    await page
      .getByRole("status")
      .filter({ hasText: "Browser check completed" })
      .waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
