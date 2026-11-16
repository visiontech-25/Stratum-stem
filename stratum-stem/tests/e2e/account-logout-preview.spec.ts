import { expect, test } from "@playwright/test";

// Authored, NOT RUN. Default-disabled setup only; not enabled logout/provider evidence.
test("account setup loads no identity or session work and exposes no enabled logout", async ({
  page,
  baseURL,
}) => {
  const operations: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      url.origin !== new URL(baseURL!).origin ||
      request.method() !== "GET" ||
      url.pathname.startsWith("/api/") ||
      url.pathname.startsWith("/auth/")
    )
      operations.push(`${request.method()} ${url.pathname}`);
  });
  await page.goto("/account");
  await expect(page.getByRole("heading", { name: "Read only when you request it." })).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "Session checks are unavailable" }),
  ).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Sign out this account session" })).toHaveCount(0);
  await expect(page.locator("form, input")).toHaveCount(0);
  await page.getByRole("link", { name: "Skip to content" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("main#main")).toHaveAttribute("tabindex", "-1");
  await expect(page.locator("main#main")).toBeFocused();
  const navigation = page.getByRole("navigation", { name: "Customer setup pages" });
  await expect(navigation.getByRole("link")).toHaveCount(4);
  for (const [name, href] of [
    ["Home", "/"],
    ["Sign in", "/login"],
    ["Create account", "/register"],
    ["Customer account", "/account"],
  ]) {
    const link = navigation.getByRole("link", { name, exact: true });
    await expect(link).toHaveAttribute("href", href);
    if (href === "/account") await expect(link).toHaveAttribute("aria-current", "page");
    else await expect(link).not.toHaveAttribute("aria-current", "page");
  }
  await navigation.getByRole("link", { name: "Home", exact: true }).click();
  const signIn = page.getByRole("link", { name: "Login", exact: true });
  await signIn.focus();
  await expect(signIn).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new URL("/login", baseURL!).href);
  await expect(navigation.getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(page.getByRole("button", { name: "Sign in with email", exact: true })).toBeEnabled();
  const accountStatus = navigation.getByRole("link", { name: "Customer account", exact: true });
  await accountStatus.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new URL("/account", baseURL!).href);
  await expect(
    page.getByRole("status").filter({ hasText: "Session checks are unavailable" }),
  ).toHaveCount(1);
  await expect(page.locator("form, input")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign out this account session" })).toHaveCount(0);
  expect(operations).toEqual([]);
  expect(await page.context().cookies()).toEqual([]);
  expect(
    await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
  ).toEqual({ local: 0, session: 0 });
});
