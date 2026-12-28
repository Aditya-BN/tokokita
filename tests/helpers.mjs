import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { fakeGoogle } from "./fake-google.mjs";
export const URL_ = "http://localhost:8787", SETUP = "test-setup-token-1234567890";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(f, ms = 12000, what = "condition") { const end = Date.now() + ms; let e; while (Date.now() < end) { try { const v = await f(); if (v) return v; } catch (x) { e = x; } await sleep(150); } throw new Error(`timed out: ${what} ${e ?? ""}`); }
export async function start() {
  const google = await fakeGoogle(), dir = mkdtempSync(join(tmpdir(), "nota-")), vars = join(dir, "vars");
  writeFileSync(vars, `APP_SECRET=local-test-secret-000000000000\nSETUP_TOKEN=${SETUP}\nGOOGLE_TEST_BASE=http://127.0.0.1:8799\nAI_TEST_BASE=http://127.0.0.1:8799/ai\n`);
  // Workers AI only runs in Cloudflare's cloud, so the local copy talks to a stand-in.
  writeFileSync("wrangler.test.jsonc", readFileSync("wrangler.jsonc", "utf8").replace(/^.*"ai": .*\n/m, ""));
  const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
  for (const k of Object.keys(env)) if (/^(https?|all)_proxy$/i.test(k)) delete env[k];
 
  execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "nota", "--local", "--persist-to", dir], { env, stdio: "pipe" });
  const w = spawn("npx", ["wrangler", "dev", "-c", "wrangler.test.jsonc", "--port", "8787", "--persist-to", dir, "--env-file", vars, "--show-interactive-dev-session=false"], { env, detached: true });
  let log = ""; for (const s of [w.stdout, w.stderr]) s.on("data", (d) => (log += d));
  try { await until(async () => (await fetch(`${URL_}/api/status`)).ok, 60000, "wrangler"); } catch (e) { console.log(log); throw e; }
  const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--no-sandbox", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", ...(process.env.CAM ? [`--use-file-for-fake-video-capture=${process.env.CAM}`] : [])] });
  return { google, dir, browser, log: () => log, sql: (q) => JSON.parse(execFileSync("npx", ["wrangler", "d1", "execute", "nota", "--local", "--persist-to", dir, "--json", "--command", q], { env }).toString())[0].results,
    stop: async () => { await browser.close(); google.close(); try { process.kill(-w.pid); } catch {} } };
}
/** A browser of its own with a fingerprint reader that always says yes. */
export async function device(t, opt = {}) {
  const ctx = await t.browser.newContext({ viewport: { width: 1366, height: 820 }, ...opt }); const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page); await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  page.errors = []; page.on("pageerror", (e) => page.errors.push(String(e))); page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
  page.api = (method, path, data) => page.evaluate(async ([method, path, data]) => { const r = await fetch(path, { method, headers: { "X-Nota-Key": sessionStorage.k ?? "", ...(method === "GET" ? {} : { "Content-Type": "application/json" }) }, body: method === "GET" ? undefined : JSON.stringify(data ?? {}) }); return { status: r.status, ...(await r.json()) }; }, [method, path, data]);
  page.verified = (ok) => cdp.send("WebAuthn.setUserVerified", { authenticatorId, isUserVerified: ok });
  return page;
}
