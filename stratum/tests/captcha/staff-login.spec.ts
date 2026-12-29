import { expect, test } from "@playwright/test";

// A simulated widget/HTTP boundary verifies presentation and token forwarding, not real Auth or CAPTCHA.
const widget = `window.turnstile = {
  render(container, options) {
    for (const [label, callback] of [
      ["Complete simulated check", () => options.callback("synthetic-single-use-token")],
      ["Expire simulated check", () => options["expired-callback"]()],
      ["Fail simulated check", () => options["error-callback"]()]
    ]) {
      const button = document.createElement("button");
      button.type = "button"; button.textContent = label;
      button.addEventListener("click", callback); container.append(button);
    }
    return "synthetic-widget";
  },
  remove() { document.querySelector('[aria-describedby="staff-captcha-status"] > div')?.replaceChildren(); }
};`;

test.beforeEach(async ({ page }) => {
  await page.route("https://challenges.cloudflare.com/**", (route) =>
    route.fulfill({ contentType: "application/javascript", body: widget }),
  );
  await page.route("**/auth/csrf", (route) =>
    route.fulfill({
      json: { ok: true, csrf: `${"a".repeat(43)}.${"b".repeat(43)}` },
    }),
  );
});

test("waits for a fresh check, clears credentials and submits its token exactly once", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const response = await page.goto("/login");
  expect(response?.headers()["content-security-policy"]).toContain(
    "frame-src https://challenges.cloudflare.com",
  );
  await expect(page.getByText("Welcome back")).toBeVisible();
  const submit = page.getByRole("button", { name: "Sign in", exact: true });
  await expect(submit).toBeDisabled();
  const script = page.locator("script#staff-turnstile");
  expect(await script.evaluate((element) => (element as HTMLScriptElement).nonce)).toMatch(
    /^[A-Za-z0-9+/]{32}$/,
  );
  await page.getByRole("button", { name: "Complete simulated check" }).click();
  await expect(submit).toBeEnabled();
  await page.getByLabel("Email address").fill("synthetic@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("synthetic-only");
  const posts: string[] = [];
  await page.route("**/auth/password", async (route) => {
    posts.push(route.request().postData() ?? "");
    await expect(page.getByLabel("Email address")).toHaveValue("");
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
    await route.fulfill({ status: 401, json: { ok: false } });
  });
  await submit.click();
  await expect(page.locator("#login-status")).toContainText("not confirmed");
  expect(posts).toHaveLength(1);
  expect(new URLSearchParams(posts[0]).get("captcha_token")).toBe("synthetic-single-use-token");
  await expect(submit).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  expect(errors).toEqual([]);
});

for (const action of ["Expire", "Fail"]) {
  test(`${action.toLowerCase()} invalidates the token and prevents submission`, async ({
    page,
  }) => {
    await page.goto("/login");
    await page.getByRole("button", { name: "Complete simulated check" }).click();
    const submit = page.getByRole("button", { name: "Sign in", exact: true });
    await expect(submit).toBeEnabled();
    await page.getByRole("button", { name: `${action} simulated check` }).click();
    await expect(submit).toBeDisabled();
    // A late success callback must not revive an expired/failed check.
    await page.getByRole("button", { name: "Complete simulated check" }).click();
    await expect(submit).toBeDisabled();
  });
}

test("a background login tab presents a fresh check when shown", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  });
  await page.goto("/login");
  const submit = page.getByRole("button", { name: "Sign in", exact: true });
  const check = page.getByRole("button", { name: "Complete simulated check" });
  const visibility = (value: "visible" | "hidden") =>
    page.evaluate((state) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
      document.dispatchEvent(new Event("visibilitychange"));
    }, value);
  await expect(page.locator("#staff-captcha-status")).toContainText("Complete the security check");
  await expect(check).toHaveCount(0);
  await visibility("visible");
  await expect(submit).toBeDisabled();
  await check.click();
  await expect(submit).toBeEnabled();
  await visibility("hidden");
  await expect(check).toHaveCount(0);
  await visibility("visible");
  await expect(check).toHaveCount(1);
  await expect(submit).toBeDisabled();
  await check.click();
  await expect(submit).toBeEnabled();
});

test("a blocked widget explains the failure and keeps sign-in disabled", async ({ page }) => {
  await page.route("https://challenges.cloudflare.com/**", (route) => route.abort());
  await page.goto("/login");
  await expect(page.locator("#staff-captcha-status")).toContainText("unavailable");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeDisabled();
});
