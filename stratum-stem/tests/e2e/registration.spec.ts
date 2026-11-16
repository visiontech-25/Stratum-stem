import { expect, test } from "@playwright/test";

test("registration inputs, Google and email actions explain setup and clear drafts safely", async ({
  page,
}, testInfo) => {
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (
      request.method() !== "GET" ||
      url.pathname.startsWith("/api/account/") ||
      url.pathname.startsWith("/auth/")
    )
      requests.push(request.method());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/register");
  await expect(page.getByRole("heading", { name: "Create an account", exact: true })).toBeVisible();
  for (const label of ["Full name", "Email address", "Password", "Confirm password"]) {
    await expect(page.getByLabel(label, { exact: true })).toBeEnabled();
  }
  const emailAction = page.getByRole("button", { name: "Create account with email", exact: true });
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
  await page.getByLabel("Full name", { exact: true }).fill("Synthetic Student");
  await page.getByLabel("Email address", { exact: true }).fill("synthetic@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("synthetic-password");
  await page.getByLabel("Confirm password", { exact: true }).fill("synthetic-password");
  await page.getByRole("button", { name: "Show password", exact: true }).click();
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "text");
  await expect(page.getByLabel("Confirm password", { exact: true })).toHaveAttribute(
    "type",
    "password",
  );
  await page.getByRole("button", { name: "Show confirm password", exact: true }).click();
  await expect(page.getByLabel("Confirm password", { exact: true })).toHaveAttribute(
    "type",
    "text",
  );
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("synthetic-password");
  await expect(page.getByLabel("Confirm password", { exact: true })).toHaveValue(
    "synthetic-password",
  );
  await page.getByRole("button", { name: "Create account with email", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Your entries were cleared");
  for (const label of ["Full name", "Email address", "Password", "Confirm password"]) {
    await expect(page.getByLabel(label, { exact: true })).toHaveValue("");
  }
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "password");
  await expect(page.getByLabel("Confirm password", { exact: true })).toHaveAttribute(
    "type",
    "password",
  );
  await page.getByRole("button", { name: "Continue with Google", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Sign-in is not available yet");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({
    path: testInfo.outputPath("registration.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("link", { name: "Already registered? Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(
    page.getByRole("button", { name: "Continue with Google", exact: true }),
  ).toBeEnabled();
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
  expect(await page.context().cookies()).toEqual([]);
  expect(
    await page.evaluate(() => ({ local: localStorage.length, session: sessionStorage.length })),
  ).toEqual({ local: 0, session: 0 });
});
