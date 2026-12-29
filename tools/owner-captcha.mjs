/** Ephemeral loopback browser check; Supabase, rather than this page, verifies the single-use token. */
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

/**
 * Obtain one genuine Turnstile token in the operator's browser without exposing account credentials.
 * @param {{siteKey:string,openBrowser:function,timeoutMs?:number}} options Public Turnstile site key,
 * local browser-opening callback, and optional wait limit of 1–300000 milliseconds (default five minutes).
 * @returns {Promise<string>} One bounded token, kept in memory for the next Supabase Auth request.
 * @throws {Error} Fixed local validation, browser, timeout or server errors; the temporary server always closes.
 * The widget must allow hostname 127.0.0.1. No password, project key or session enters the browser page.
 */
export async function completeOwnerCaptcha({
  siteKey,
  openBrowser,
  timeoutMs = 300000,
}) {
  if (
    !/^[A-Za-z0-9_-]{10,200}$/.test(siteKey ?? "") ||
    typeof openBrowser !== "function" ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 300000
  )
    throw new Error("Invalid browser verification settings.");
  const path = `/${randomBytes(32).toString("hex")}`;
  const scriptNonce = randomBytes(24).toString("base64");
  let origin, timer, resolveToken, rejectToken;
  const token = new Promise((resolve, reject) => {
    resolveToken = resolve;
    rejectToken = reject;
  });
  const server = createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Content-Type-Options", "nosniff");
    const reply = (status, message) => {
      response.writeHead(status, {
        "Content-Type": "text/plain; charset=utf-8",
      });
      response.end(message);
      request.resume();
    };
    if (request.headers.host !== new URL(origin).host)
      return reply(403, "Request denied.");
    if (request.method === "GET" && request.url === path) {
      response.setHeader(
        "Content-Security-Policy",
        `default-src 'none'; script-src 'nonce-${scriptNonce}' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; style-src 'nonce-${scriptNonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      );
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Stratum owner verification</title>
<style nonce="${scriptNonce}">body{font:18px system-ui;margin:0;background:#f6f7f9;color:#202632}main{max-width:34rem;margin:12vh auto;padding:2rem;background:white;border-radius:1rem}h1{font-size:1.5rem}p{line-height:1.5}#challenge{min-height:70px}@media(max-width:600px){main{margin:2rem 1rem;padding:1.25rem}}</style>
<main><h1>Verify your Stratum owner setup</h1><p>Complete the security check below, then return to the private PowerShell window.</p><div id="challenge"></div><p id="status" role="status">Loading security check…</p><p>Keep this tab open until verification finishes.</p></main>
<script nonce="${scriptNonce}">
const status = document.getElementById("status");
let completed = false;
function unavailable() { if (!completed) status.textContent = "Verification did not complete. Check that this Turnstile widget allows 127.0.0.1, then restart setup."; }
window.ownerCaptchaReady = function () {
  try { window.turnstile.render("#challenge", {
    sitekey: ${JSON.stringify(siteKey)},
    retry: "never", "refresh-expired": "never", "refresh-timeout": "never",
    callback: async function (captchaToken) {
      if (completed) return;
      completed = true;
      try {
        const result = await fetch(${JSON.stringify(`${path}/complete`)}, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: captchaToken }), cache: "no-store", credentials: "omit" });
        if (!result.ok) throw new Error();
        status.textContent = "Browser check completed. Return to the private PowerShell window.";
      } catch { status.textContent = "The setup window did not receive the check. Restart setup to obtain a fresh check."; }
    },
    "error-callback": function () { unavailable(); return true; },
    "expired-callback": unavailable, "timeout-callback": unavailable
  }); status.textContent = "Complete the security check."; } catch { unavailable(); }
};
</script><script nonce="${scriptNonce}" src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=ownerCaptchaReady&amp;render=explicit" async defer></script></html>`);
      return;
    }
    if (request.method !== "POST" || request.url !== `${path}/complete`)
      return reply(404, "Not found.");
    if (
      request.headers.origin !== origin ||
      request.headers["content-type"] !== "application/json"
    )
      return reply(403, "Request denied.");
    let body = "",
      bytes = 0;
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > 8192) {
        if (!response.writableEnded) reply(413, "Request too large.");
        return;
      }
      body += chunk;
    });
    request.on("error", () => {
      if (!response.writableEnded && !response.destroyed)
        reply(400, "Interrupted check.");
    });
    request.on("end", () => {
      if (response.writableEnded) return;
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        return reply(400, "Invalid check.");
      }
      if (
        !parsed ||
        Object.keys(parsed).length !== 1 ||
        typeof parsed.token !== "string" ||
        parsed.token.length < 1 ||
        parsed.token.length > 2048 ||
        !/^[!-~]+$/.test(parsed.token)
      )
        return reply(400, "Invalid check.");
      response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Check received.", () => resolveToken(parsed.token));
    });
  });
  server.requestTimeout = 10000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 1000;
  server.on("error", () => {
    if (origin)
      rejectToken(new Error("Local browser verification is unavailable."));
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    origin = `http://127.0.0.1:${server.address().port}`;
    timer = setTimeout(
      () => rejectToken(new Error("Browser verification timed out.")),
      timeoutMs,
    );
    const [result] = await Promise.all([
      token,
      Promise.resolve().then(() => openBrowser(`${origin}${path}`)),
    ]);
    return result;
  } finally {
    clearTimeout(timer);
    server.closeAllConnections();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  }
}
