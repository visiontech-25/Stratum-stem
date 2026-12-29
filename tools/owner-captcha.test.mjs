import assert from "node:assert/strict";
import { test } from "node:test";
import { completeOwnerCaptcha } from "./owner-captcha.mjs";

const siteKey = "synthetic-public-site-key";
const syntheticToken = "synthetic-single-use-check";

async function submit(url, body, headers = {}) {
  return fetch(`${url}/complete`, {
    method: "POST",
    headers: {
      Origin: new URL(url).origin,
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

test("serves a private no-store browser check, returns one token and closes the listener", async () => {
  let localUrl;
  const result = await completeOwnerCaptcha({
    siteKey,
    openBrowser: async (url) => {
      localUrl = url;
      assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{64}$/);
      const page = await fetch(url);
      assert.equal(page.headers.get("cache-control"), "no-store");
      assert.equal(page.headers.get("referrer-policy"), "no-referrer");
      assert.match(
        page.headers.get("content-security-policy"),
        /frame-ancestors 'none'/,
      );
      const html = await page.text();
      assert.ok(html.includes("challenges.cloudflare.com/turnstile/v0/api.js"));
      assert.ok(html.includes(siteKey));
      assert.ok(
        !html.includes("sb_secret_") && !html.includes("sb_publishable_"),
      );
      assert.equal((await submit(url, { token: syntheticToken })).status, 200);
    },
  });
  assert.equal(result, syntheticToken);
  await assert.rejects(fetch(localUrl));
});

test("rejects foreign origins, unexpected content and unbounded tokens before accepting the check", async () => {
  await completeOwnerCaptcha({
    siteKey,
    openBrowser: async (url) => {
      assert.equal(
        (
          await submit(
            url,
            { token: syntheticToken },
            { Origin: "https://untrusted.invalid" },
          )
        ).status,
        403,
      );
      assert.equal(
        (
          await submit(
            url,
            { token: syntheticToken },
            { "Content-Type": "text/plain" },
          )
        ).status,
        403,
      );
      for (const body of [
        { token: "" },
        { token: "x".repeat(2049) },
        { token: syntheticToken, extra: true },
        { token: "has whitespace" },
      ]) {
        assert.equal((await submit(url, body)).status, 400);
      }
      assert.equal(
        (await submit(url, { token: "x".repeat(9000) })).status,
        413,
      );
      assert.equal((await submit(url, { token: syntheticToken })).status, 200);
    },
  });
});

test("times out and closes its temporary listener", async () => {
  let localUrl;
  await assert.rejects(
    completeOwnerCaptcha({
      siteKey,
      timeoutMs: 25,
      openBrowser: async (url) => {
        localUrl = url;
      },
    }),
    /timed out/,
  );
  await assert.rejects(fetch(localUrl));
});

test("a failed browser launch closes its temporary listener", async () => {
  let localUrl;
  await assert.rejects(
    completeOwnerCaptcha({
      siteKey,
      openBrowser: async (url) => {
        localUrl = url;
        throw new Error("Synthetic launch failure.");
      },
    }),
    /launch failure/,
  );
  await assert.rejects(fetch(localUrl));
});

test("invalid public keys or timeout bounds never open a browser", async () => {
  let opened = false;
  for (const settings of [
    { siteKey: "<script>invalid</script>" },
    { timeoutMs: 0 },
    { timeoutMs: 300001 },
  ]) {
    await assert.rejects(
      completeOwnerCaptcha({
        siteKey,
        openBrowser: () => {
          opened = true;
        },
        ...settings,
      }),
      /Invalid/,
    );
  }
  assert.equal(opened, false);
});
