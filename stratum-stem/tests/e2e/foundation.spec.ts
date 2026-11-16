import { expect, test } from "@playwright/test";

const paths = ["/", "/login"];

for (const path of paths) {
  test(`${path} renders an honest responsive foundation`, async ({ page, baseURL }, testInfo) => {
    const errors: string[] = [];
    const unexpectedRequests: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("request", (request) => {
      if (!request.url().startsWith(`${baseURL}/`) || request.method() !== "GET")
        unexpectedRequests.push(`${request.method()} ${new URL(request.url()).pathname}`);
    });
    await page.emulateMedia({ colorScheme: "light" });
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expect(page.locator("main")).toBeVisible();
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await expect(page.locator("body")).not.toContainText("Internal Server Error");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    const lightScreenshot = testInfo.outputPath("foundation-light.png");
    await page.screenshot({
      path: lightScreenshot,
      fullPage: true,
      animations: "disabled",
      scale: "css",
    });
    await testInfo.attach("foundation-light", { path: lightScreenshot, contentType: "image/png" });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
    });
    await expect(page.locator("main")).toBeVisible();
    expect(
      await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme),
    ).toContain("dark");
    const darkScreenshot = testInfo.outputPath("foundation-dark.png");
    await page.screenshot({
      path: darkScreenshot,
      fullPage: true,
      animations: "disabled",
      scale: "css",
    });
    await testInfo.attach("foundation-dark", { path: darkScreenshot, contentType: "image/png" });
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main$/);
    expect(errors).toEqual([]);
    expect(unexpectedRequests).toEqual([]);
  });
}

test("customer login accepts input and explains incomplete setup without sending credentials", async ({
  page,
}) => {
  const submissions: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") submissions.push(request.method());
  });
  await page.goto("/login");
  await expect(page.getByRole("status")).toContainText("Sign-in is not available yet");
  await expect(page.getByLabel("Email address")).toBeEnabled();
  await expect(page.getByLabel("Password", { exact: true })).toBeEnabled();
  const emailAction = page.getByRole("button", { name: "Sign in with email", exact: true });
  const googleAction = page.getByRole("button", { name: "Continue with Google", exact: true });
  const emailBounds = await emailAction.boundingBox();
  const googleBounds = await googleAction.boundingBox();
  expect(googleBounds).toMatchObject({ width: emailBounds!.width, height: emailBounds!.height });
  expect(googleBounds!.y).toBeGreaterThan(emailBounds!.y);
  expect(await googleAction.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
    "rgb(8, 126, 139)",
  );
  expect(await emailAction.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
    "rgb(8, 126, 139)",
  );
  expect(
    await googleAction
      .locator("svg")
      .evaluate((element) => getComputedStyle(element).backgroundColor),
  ).toBe("rgba(0, 0, 0, 0)");
  await page.getByLabel("Email address").fill("synthetic@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("synthetic-password");
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Show password", exact: true }).click();
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "text");
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("synthetic-password");
  await page.getByRole("button", { name: "Sign in with email", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Your entries were cleared");
  await expect(page.getByLabel("Email address")).toHaveValue("");
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Continue with Google", exact: true }).click();
  await expect(page.locator("form")).toHaveCount(1);
  expect(submissions).toEqual([]);
  expect(await page.context().cookies()).toEqual([]);
  expect(
    await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
  ).toEqual({ local: 0, session: 0 });
  await page.getByRole("link", { name: /Back to Stratum Stem/ }).click();
  await expect(page).toHaveURL(/\/$/);
});

test("actual responses enforce fresh nonces, no-store and restricted sources", async ({
  request,
}) => {
  for (const path of ["/", "/login", "/foundation-not-found"]) {
    const first = await request.get(path, {
      headers: { "x-nonce": "caller-controlled", "Content-Security-Policy": "script-src *" },
    });
    const second = await request.get(path);
    expect(first.status()).toBe(path === "/foundation-not-found" ? 404 : 200);
    const headers = first.headers();
    const csp = headers["content-security-policy"];
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{32}$/);
    expect(csp).not.toContain("caller-controlled");
    expect(second.headers()["content-security-policy"]).not.toBe(csp);
    for (const value of ["'unsafe-inline'", "'unsafe-eval'", "*"]) expect(csp).not.toContain(value);
    for (const directive of ["object-src 'none'", "form-action 'none'", "frame-ancestors 'none'"])
      expect(csp).toContain(directive);
    expect(headers["cache-control"]).toContain("no-store");
    expect(headers["x-robots-tag"]).toContain("noindex");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["referrer-policy"]).toBe("no-referrer");
    expect(headers).not.toHaveProperty("x-powered-by");
    const html = await first.text();
    expect(html).toContain(`nonce="${nonce}"`);
    expect(html).not.toContain('nonce="caller-controlled"');
  }
  const robots = await request.get("/robots.txt");
  expect(robots.status()).toBe(200);
  expect(await robots.text()).toContain("Disallow: /");
});

test("production CSP blocks untrusted script injection without breaking hydration", async ({
  page,
}) => {
  await page.route("**/login", async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({
      response,
      body: body.replace(
        "</head>",
        "<script>document.documentElement.dataset.untrustedScript = 'executed'</script></head>",
      ),
    });
  });
  await page.goto("/login");
  expect(
    await page.evaluate(() => document.documentElement.dataset.untrustedScript),
  ).toBeUndefined();
  await page.getByRole("link", { name: /Back to Stratum Stem/ }).click();
  await expect(page.locator("main")).toBeVisible();
});
