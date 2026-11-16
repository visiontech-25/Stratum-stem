import { expect, test } from "@playwright/test";

// Unconfigured identity pages; protected destinations are exercised separately below.
for (const path of ["/login", "/mfa"]) {
  test(`${path} renders an honest responsive private foundation`, async ({
    page,
    baseURL,
  }, testInfo) => {
    const errors: string[] = [];
    const unexpectedRequests: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.origin !== new URL(baseURL!).origin ||
        request.method() !== "GET" ||
        url.pathname.startsWith("/auth/") ||
        url.pathname.startsWith("/api/")
      )
        unexpectedRequests.push(`${request.method()} ${url.pathname}`);
    });
    await page.emulateMedia({ colorScheme: "light" });
    const response = await page.goto(path);
    expect(response?.status()).toBe(200);
    await expect(page.locator("main")).toBeVisible();
    await expect(page.locator(".brand")).toHaveCount(1);
    await expect(page.locator(".brand")).toContainText("StratumStem");
    await expect(page.locator(".brand-descriptor")).toHaveText("Engineering Studio & Academy");
    const symbol = page.locator(".brand-symbol");
    await expect(symbol).toHaveAttribute("src", "/brand/stratum-symbol.png");
    await expect(symbol).toHaveAttribute("alt", "");
    await expect
      .poll(() =>
        symbol.evaluate((element) => {
          const image = element as HTMLImageElement;
          return image.complete && image.naturalWidth > 0 && image.naturalHeight > 0;
        }),
      )
      .toBe(true);
    const palette = () =>
      page.evaluate(() => {
        const root = getComputedStyle(document.documentElement);
        const body = getComputedStyle(document.body);
        const card = document.querySelector(".login-card, .foundation-notice");
        return {
          background: root.getPropertyValue("--color-bg").trim(),
          action: root.getPropertyValue("--color-primary-action").trim(),
          scheme: root.colorScheme,
          body: body.backgroundColor,
          card: card ? getComputedStyle(card).backgroundColor : "missing",
        };
      });
    await expect.poll(palette).toMatchObject({
      background: "#fbfdfe",
      action: "#087e8b",
      scheme: "light",
      body: "rgb(251, 253, 254)",
      card: "rgb(20, 109, 128)",
    });
    const drawing = await page.locator("body").evaluate((element) => {
      const style = getComputedStyle(element, "::before");
      return {
        mask: style.maskImage,
        repeat: style.maskRepeat,
        opacity: Number(style.opacity),
        events: style.pointerEvents,
        layer: style.zIndex,
        inset: style.inset,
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
    await expect(page.locator("h1")).toHaveCount(1);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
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
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
    });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await expect.poll(palette).toMatchObject({
      background: "#121e24",
      action: "#90f6f4",
      scheme: "dark",
      body: "rgb(18, 30, 36)",
      card: "rgb(29, 107, 129)",
    });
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
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "light";
    });
    await expect.poll(palette).toMatchObject({ background: "#fbfdfe", scheme: "light" });
    await page.emulateMedia({ colorScheme: "light" });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "dark";
    });
    await expect.poll(palette).toMatchObject({ background: "#121e24", scheme: "dark" });
    await page.evaluate(() => {
      delete document.documentElement.dataset.theme;
    });
    await expect.poll(palette).toMatchObject({ background: "#fbfdfe", scheme: "light" });
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main$/);
    await expect(page.locator("main#main")).toHaveAttribute("tabindex", "-1");
    await expect(page.locator("main#main")).toBeFocused();
    expect(errors).toEqual([]);
    expect(unexpectedRequests).toEqual([]);
  });
}

// Denied pages expose assistance links, never workspace navigation or private records.
for (const path of ["/setup", "/sessions"]) {
  test(path + " withholds private navigation until admission", async ({ page, baseURL }) => {
    const operations: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (
        url.origin !== new URL(baseURL!).origin ||
        request.method() !== "GET" ||
        url.pathname.startsWith("/auth/") ||
        url.pathname.startsWith("/api/")
      )
        operations.push(url.pathname);
    });
    await page.goto(path);
    await expect(page.getByRole("heading", { name: "Private access unavailable" })).toBeVisible();
    await expect(page.locator("nav, form, input, select, table")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByRole("link", { name: "Return to sign-in assistance" }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole("status")).toContainText("Sign-in is not available yet");
    await expect(page.getByLabel("Email address")).toBeEnabled();
    await expect(page.getByLabel("Password", { exact: true })).toBeEnabled();
    await expect(page.getByRole("navigation", { name: "Staff access pages" })).toHaveCount(0);
    expect(operations).toEqual([]);
    expect(await page.context().cookies()).toEqual([]);
    expect(
      await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
    ).toEqual({ local: 0, session: 0 });
  });
}

test("identity pages support keyboard access without private navigation", async ({ page }) => {
  for (const path of ["/login", "/mfa"]) {
    await page.goto(path);
    await expect(page.getByRole("navigation", { name: "Staff access pages" })).toHaveCount(0);
    await page.getByRole("link", { name: "Skip to content" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("main#main")).toBeFocused();
    expect(await page.context().cookies()).toEqual([]);
  }
});

test("home denies private admission without granting a session", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Private access unavailable" })).toBeVisible();
  await expect(page.locator("form, input, nav")).toHaveCount(0);
  await page.getByRole("link", { name: "Return to sign-in assistance" }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.context().cookies()).toEqual([]);
});

test("team login accepts input and explains incomplete setup without sending credentials", async ({
  page,
}, testInfo) => {
  const submissions: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") submissions.push(request.method());
  });
  await page.goto("/login");
  await expect(page.getByRole("status")).toContainText("Sign-in is not available yet");
  await expect(page.getByLabel("Email address")).toBeEnabled();
  await expect(page.getByLabel("Password", { exact: true })).toBeEnabled();
  const emailAction = page.getByRole("button", { name: "Sign in", exact: true });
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
  await page.getByRole("button", { name: "Show password", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "text");
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("synthetic-password");
  await page.getByRole("button", { name: "Hide password", exact: true }).click();
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Show password", exact: true }).click();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Your entries were cleared");
  await expect(page.getByLabel("Email address")).toHaveValue("");
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "password");
  await page.getByRole("button", { name: "Continue with Google", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Google sign-in is not available yet");
  await page.screenshot({
    path: testInfo.outputPath("admin-login.png"),
    fullPage: true,
    animations: "disabled",
  });
  await expect(page.locator("form")).toHaveCount(1);
  expect(submissions).toEqual([]);
  expect(await page.context().cookies()).toEqual([]);
  expect(
    await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
  ).toEqual({ local: 0, session: 0 });
  await expect(
    page.getByRole("link", { name: /Read the implementation and launch status/ }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Skip to content" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("main#main")).toBeFocused();
});

test("actual pages, redirects, errors and robots receive safe headers", async ({ request }) => {
  for (const path of ["/", "/login", "/setup", "/foundation-not-found"]) {
    const first = await request.get(path, {
      maxRedirects: 0,
      headers: { "x-nonce": "caller-controlled", "Content-Security-Policy": "script-src *" },
    });
    const second = await request.get(path, { maxRedirects: 0 });
    expect(first.status()).toBe(path === "/foundation-not-found" ? 404 : 200);
    const headers = first.headers();
    const csp = headers["content-security-policy"];
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{32}$/);
    expect(csp).not.toContain("caller-controlled");
    expect(second.headers()["content-security-policy"]).not.toBe(csp);
    for (const value of ["'unsafe-inline'", "'unsafe-eval'", "*"]) expect(csp).not.toContain(value);
    for (const directive of ["object-src 'none'", "form-action 'self'", "frame-ancestors 'none'"])
      expect(csp).toContain(directive);
    expect(headers["cache-control"]).toContain("no-store");
    expect(headers["x-robots-tag"]).toContain("noindex");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["referrer-policy"]).toBe("no-referrer");
    expect(headers).not.toHaveProperty("x-powered-by");
    if (path !== "/") expect(await first.text()).toContain(`nonce="${nonce}"`);
  }
  const robots = await request.get("/robots.txt");
  expect(robots.status()).toBe(200);
  expect(await robots.text()).toContain("Disallow: /");
  expect(robots.headers()["x-robots-tag"]).toContain("noindex");
});

test("production CSP blocks untrusted document scripts and permits keyboard navigation", async ({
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
  await page.getByRole("link", { name: "Skip to content" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("main#main")).toBeFocused();
});
