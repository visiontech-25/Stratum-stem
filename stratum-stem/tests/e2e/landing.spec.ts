import { expect, test } from "@playwright/test";

const orderedSections = [
  "header",
  "hero",
  "services",
  "showcase",
  "courses",
  "proof",
  "pricing",
  "demo",
  "faq",
  "inquiry",
  "team",
  "footer",
];

const sectionNames = [
  "Engineering ideas. Empowering minds. Building tomorrow.",
  "What would you like to explore?",
  "Real work deserves a closer look.",
  "Find your next learning project.",
  "Let the evidence do the talking.",
  "Clear scope. Clear costs.",
  "A closer look, without the guesswork.",
  "A few things worth knowing.",
  "Start with a question.",
  "People behind the ideas.",
];

test("landing presents all twelve guide sections in order with unique, labelled destinations", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("h1")).toHaveCount(1);
  expect(
    await page
      .locator("[data-landing-section]")
      .evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("data-landing-section")),
      ),
  ).toEqual(orderedSections);
  for (const name of sectionNames) {
    await expect(page.getByRole("region", { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole("contentinfo")).toHaveAccessibleName("Contact and updates");
  const ids = await page
    .locator("[id]")
    .evaluateAll((elements) => elements.map((element) => element.id));
  expect(new Set(ids).size).toBe(ids.length);
  expect(
    await page.locator('a[href^="#"]').evaluateAll((links) =>
      links.every((link) => {
        const href = link.getAttribute("href");
        return href !== null && href.length > 1 && document.getElementById(href.slice(1)) !== null;
      }),
    ),
  ).toBe(true);
});

test("hero explains engineering services, STEM learning and audiences without opening workflows", async ({
  page,
}) => {
  const description =
    "From electronics, coding and engineering design to prototyping, automation and technical solutions, " +
    "we bring ideas to life. Through our Engineering Studio and Academy, we provide practical engineering services, " +
    "innovative solutions and hands-on STEM learning for individuals, students, schools, universities, businesses " +
    "and organisations. Wherever there is an idea to explore or a problem to solve, we help make it happen.";
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate((scheme) => {
      document.documentElement.dataset.theme = scheme;
    }, colorScheme);
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      const hero = page.getByRole("region", { name: sectionNames[0], exact: true });
      await expect(hero.getByRole("heading", { level: 1 })).toHaveText(sectionNames[0]);
      await expect(hero.locator(".hero-description")).toHaveText(description);
      await expect(hero.locator(".hero-context")).toContainText(
        "Engineering services & technical solutions",
      );
      await expect(hero.locator(".hero-context")).toContainText("Hands-on STEM learning");
      await expect(hero).toContainText(
        "Requests do not confirm work, visits, payments or enrollment.",
      );
      for (const name of ["Engineering Studio", "Academy"]) {
        await expect(hero.getByRole("link", { name, exact: true })).toBeVisible();
      }
      expect(
        await hero
          .locator("h1, .hero-description, .hero-context")
          .evaluateAll((elements) =>
            elements.every(
              (element) =>
                element.scrollWidth <= element.clientWidth &&
                element.scrollHeight <= element.clientHeight,
            ),
          ),
      ).toBe(true);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    }
  }
});

test("Studio, Academy and navigation lead to real local sections", async ({ page }) => {
  await page.goto("/");
  for (const [name, id] of [
    ["Engineering Studio", "studio"],
    ["Academy", "academy"],
  ] as const) {
    const link = page
      .getByRole("region", { name: sectionNames[0], exact: true })
      .getByRole("link", { name });
    await expect(link).toHaveAttribute("href", `/${id}`);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/${id}$`));
    await expect(page.locator("main")).toBeVisible();
    await expect(page.getByRole("link", { name: "Sign up", exact: true })).toHaveAttribute(
      "href",
      "/register",
    );
    await page.goto("/");
  }
  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  for (const [name, id] of [
    ["Services", "/services"],
    ["Courses", "/academy/classes"],
    ["Demo", "#demo"],
    ["Contact", "/contact"],
    ["Inquiry availability", "#inquiry"],
  ] as const) {
    await navigation.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${id}$`));
    await expect(page.locator(id.startsWith("#") ? id : "main")).toBeVisible();
    await page.goto("/");
  }
});

test("missing publication inputs are explicit, not fabricated offers or evidence", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  await expect(page.locator("#showcase")).toContainText("Media publication is not enabled");
  await expect(page.locator("#showcase .slot-frame")).toHaveCount(4);
  await expect(page.locator("#showcase")).toContainText("Awaiting media from our team");
  await page.locator("#showcase").screenshot({ path: testInfo.outputPath("landing-media.png") });
  await expect(page.locator("#courses")).toContainText("Published catalogue unavailable");
  await expect(page.locator("#courses")).toContainText("neither is assumed");
  await expect(page.locator("#proof")).toContainText("Published catalogue unavailable");
  await expect(page.locator("#pricing")).toContainText("Plan publication is not enabled");
  await expect(page.locator("#demo")).toContainText("No webcam or meeting embed loads here");
  await expect(page.locator("#team")).toContainText("starting with seven cofounders");
  await expect(page.locator("#team")).toContainText("Team publication is not enabled");
  await expect(page.locator("#team")).toContainText("no identities are invented");
  await expect(page.locator("#contact")).toContainText(
    "Reviewed published-contact presentation is disabled",
  );
  await expect(page.locator('#legal a[href="/privacy"]')).toBeVisible();
  await expect(page.locator('#legal a[href="/terms"]')).toBeVisible();
  await expect(page.locator("video, iframe, canvas")).toHaveCount(0);
  await expect(page.locator("img:not(.brand-symbol)")).toHaveCount(0);
  const brandImages = page.locator("img.brand-symbol");
  expect(await brandImages.count()).toBeGreaterThan(0);
  for (const image of await brandImages.all()) {
    await expect(image).toHaveAttribute("src", "/brand/stratum-symbol.png");
    await expect(image).toHaveAttribute("alt", "");
    // The footer logo is intentionally lazy: bring each instance into view before checking decoding.
    await image.scrollIntoViewIfNeeded();
    await expect
      .poll(() =>
        image.evaluate(
          (element) =>
            element instanceof HTMLImageElement && element.complete && element.naturalWidth > 0,
        ),
      )
      .toBe(true);
  }
  await expect(page.locator('link[rel="icon"][href^="/icon.png"]')).toHaveCount(1);
  await expect(page.locator("#studio .service-topics")).toContainText("Firmware");
  await expect(page.locator("#academy .service-topics")).toContainText("Hands-on STEM");
  await expect(page.locator('a[href^="mailto:"], a[href^="tel:"], a[href^="https:"]')).toHaveCount(
    0,
  );
});

test("keyboard skip link works while unpublished FAQ answers remain withheld", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("main")).toBeFocused();
  await expect(page.locator("#faq")).toContainText("Reviewed FAQ publication is not enabled here.");
  await expect(page.locator("#faq details, #faq summary")).toHaveCount(0);
});

test("browsing and FAQ use create no intake, Auth request, third-party loading or stored state", async ({
  page,
  baseURL,
}) => {
  const unexpected: string[] = [];
  const runtimeErrors: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.origin !== new URL(baseURL!).origin ||
      request.method() !== "GET" ||
      url.pathname.startsWith("/api/") ||
      url.pathname.startsWith("/auth/")
    ) {
      unexpected.push(`${request.method()} ${url.origin}${url.pathname}`);
    }
  });
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") runtimeErrors.push(message.text());
  });
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Login", exact: true })).toHaveAttribute(
    "href",
    "/login",
  );
  await expect(page.getByRole("link", { name: "Sign up", exact: true })).toHaveAttribute(
    "href",
    "/register",
  );
  await expect(page.locator("#inquiry")).toContainText("Inquiry submission unavailable");
  await expect(
    page.getByRole("link", { name: "Request a workshop visit", exact: true }),
  ).toHaveAttribute("href", "/workshop-visit");
  await expect(page.locator("form, input, select, textarea")).toHaveCount(0);
  await expect(page.locator("#faq details")).toHaveCount(0);
  for (const summary of await page.locator("summary").all()) await summary.click();
  await page.getByRole("navigation").getByRole("link", { name: "Inquiry availability" }).click();
  await page.keyboard.press("Enter");
  expect(unexpected).toEqual([]);
  expect(runtimeErrors).toEqual([]);
  expect(await page.context().cookies()).toEqual([]);
  expect(
    await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
  ).toEqual({ local: 0, session: 0 });
});

test("landing account links reach usable login and registration forms without automatic account activity", async ({
  page,
  baseURL,
}) => {
  const unexpected: string[] = [];
  const runtimeErrors: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.origin !== new URL(baseURL!).origin ||
      request.method() !== "GET" ||
      url.pathname.startsWith("/api/") ||
      url.pathname.startsWith("/auth/")
    ) {
      unexpected.push(`${request.method()} ${url.origin}${url.pathname}`);
    }
  });
  page.on("pageerror", (error) => runtimeErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") runtimeErrors.push(message.text());
  });

  async function expectSetup(signup = false) {
    await expect(
      page.getByRole("heading", { name: signup ? "Create an account" : "Sign in", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("status")).toContainText("Sign-in is not available yet");
    for (const name of [
      "Continue with Google",
      signup ? "Create account with email" : "Sign in with email",
      "Send confirmation email again",
    ]) {
      const button = page.getByRole("button", { name, exact: true });
      await expect(button).toBeVisible();
      await expect(button).toBeEnabled();
    }
    for (const label of ["Email address", "Password"]) {
      await expect(page.getByLabel(label, { exact: true })).toBeEnabled();
      await expect(page.getByLabel(label, { exact: true })).toHaveValue("");
    }
    await expect(page.locator("form")).toHaveCount(1);
    await expect(page.locator('iframe, script[src*="challenges.cloudflare.com"]')).toHaveCount(0);
    if (signup) {
      await expect(page.getByLabel("Full name", { exact: true })).toBeEnabled();
      await expect(page.getByLabel("Confirm password", { exact: true })).toBeEnabled();
    } else {
      await expect(
        page.getByRole("heading", { name: "Confirm your email", exact: true }),
      ).toBeVisible();
      await expect(page.locator("#email-confirmation")).toContainText(
        "Follow the link in your confirmation email",
      );
    }
  }

  await page.goto("/");
  await page.getByRole("link", { name: "Login", exact: true }).click();
  await expect(page).toHaveURL(new URL("/login", baseURL!).href);
  await expectSetup();

  // Fresh document entry checks the actual keyboard skip-link path rather than click focus.
  await page.goto("/login");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("main")).toBeFocused();

  await page.goto("/");
  await page.getByRole("link", { name: "Sign up", exact: true }).click();
  await expect(page).toHaveURL(new URL("/register", baseURL!).href);
  await expectSetup(true);
  await page.getByRole("link", { name: "Already registered? Sign in", exact: true }).click();
  await expect(page).toHaveURL(new URL("/login", baseURL!).href);
  const confirmation = page.locator("#email-confirmation");
  await expect(confirmation).toHaveAttribute("tabindex", "-1");
  await expect(confirmation).toHaveAttribute("aria-labelledby", "email-confirmation-title");
  await confirmation.focus();
  await expect(confirmation).toBeFocused();
  expect(unexpected).toEqual([]);
  expect(runtimeErrors).toEqual([]);
  expect(await page.context().cookies()).toEqual([]);
  expect(
    await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
  ).toEqual({ local: 0, session: 0 });
});

test("service topic rectangles stay equal and level, including wrapped labels", async ({
  page,
}) => {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate((scheme) => {
      document.documentElement.dataset.theme = scheme;
    }, colorScheme);
    for (const width of [1440, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      await expect(page.locator(".service-topics li")).toHaveCount(6);
      const measure = () =>
        page.locator(".service-path").evaluateAll((cards) =>
          cards.map((card) => {
            const box = card.getBoundingClientRect();
            const topics = card.querySelector(".service-topics")!.getBoundingClientRect();
            return {
              top: box.top,
              height: box.height,
              topicsTop: topics.top,
              rows: Array.from(card.children, (child) => child.getBoundingClientRect().top),
              chips: Array.from(card.querySelectorAll(".service-topics li"), (chip) => {
                const rect = chip.getBoundingClientRect();
                return {
                  width: rect.width,
                  height: rect.height,
                  top: rect.top,
                  contained:
                    chip.scrollWidth <= chip.clientWidth && chip.scrollHeight <= chip.clientHeight,
                };
              }),
            };
          }),
        );
      const check = (cards: Awaited<ReturnType<typeof measure>>) => {
        for (const card of cards) {
          for (const chip of card.chips) {
            expect(Math.abs(chip.width - card.chips[0].width)).toBeLessThanOrEqual(1);
            expect(Math.abs(chip.height - card.chips[0].height)).toBeLessThanOrEqual(1);
            expect(Math.abs(chip.top - card.chips[0].top)).toBeLessThanOrEqual(1);
            expect(chip.contained).toBe(true);
          }
        }
        expect(Math.abs(cards[0].chips[0].width - cards[1].chips[0].width)).toBeLessThanOrEqual(1);
        expect(Math.abs(cards[0].chips[0].height - cards[1].chips[0].height)).toBeLessThanOrEqual(
          1,
        );
        if (width === 1440) {
          expect(Math.abs(cards[0].height - cards[1].height)).toBeLessThanOrEqual(1);
          expect(Math.abs(cards[0].topicsTop - cards[1].topicsTop)).toBeLessThanOrEqual(1);
          for (const [index, top] of cards[0].rows.entries()) {
            expect(Math.abs(top - cards[1].rows[index])).toBeLessThanOrEqual(1);
          }
          expect(Math.abs(cards[0].chips[0].height - cards[1].chips[0].height)).toBeLessThanOrEqual(
            1,
          );
        }
      };
      const before = await measure();
      check(before);
      // Synthetic browser-only stress text; never published as catalogue/service content.
      await page
        .locator("#academy .service-topics li")
        .last()
        .evaluate((chip) => {
          chip.textContent =
            "Learning by making with electronics and connected systems through practical coding activities";
        });
      await page.locator("#academy .service-audience").evaluate((element) => {
        element.textContent +=
          " A longer description of the intended audience must expand shared rows without shifting the neighbouring topic list.";
      });
      const after = await measure();
      check(after);
      expect(after[0].chips[0].height).toBeGreaterThan(before[0].chips[0].height);
      expect(after[1].chips[0].height).toBeGreaterThan(before[1].chips[0].height);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    }
  }
});

test("landing remains contained in light, dark, reduced-motion and narrow layouts", async ({
  page,
}, testInfo) => {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.evaluate((scheme) => {
      document.documentElement.dataset.theme = scheme;
    }, colorScheme);
    await page.goto("/");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    expect(
      await page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior),
    ).toBe("auto");
    await expect(page.locator("#inquiry")).toBeVisible();
    for (const selector of ["body", ".landing-header", "#pricing", ".landing-footer"]) {
      const drawing = await page.locator(selector).evaluate((element) => {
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
    }
    expect(
      await page.locator("body").evaluate((element) => element.getBoundingClientRect().height),
    ).toBeGreaterThanOrEqual(await page.evaluate(() => document.documentElement.scrollHeight - 1));
    const screenshot = testInfo.outputPath(`landing-${colorScheme}.png`);
    await page.screenshot({
      path: screenshot,
      fullPage: true,
      animations: "disabled",
      scale: "css",
    });
    await testInfo.attach(`landing-${colorScheme}`, { path: screenshot, contentType: "image/png" });
  }
  await page.setViewportSize({ width: 320, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
  await expect(page.locator("#inquiry")).toContainText("Inquiry submission unavailable");
  await expect(page.locator("#inquiry form, #inquiry input")).toHaveCount(0);
});
