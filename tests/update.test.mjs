import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { device, SETUP, sleep, start, until, URL_ } from "./helpers.mjs";
const SW = "dist/sw.js", built = readFileSync(SW, "utf8");
const old = /VERSION = "([^"]+)"/.exec(built)[1];
let t, p;
const cached = (page) => page.evaluate(() => caches.keys());
const waiting = (page) => page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r.update(); return !!r.waiting; });
before(async () => { t = await start(); }, { timeout: 120000 });
after(async () => { writeFileSync(SW, built); await t?.stop(); });

test("a message stays clear of the cart bar on a phone", async () => {
  p = await device(t, { viewport: { width: 390, height: 700 } }); await p.goto(`${URL_}/#setup=${SETUP}`);
  await p.fill("input >> nth=0", "Toko"); await p.fill("input >> nth=1", "A"); await p.click(".btn.main"); await p.waitForSelector(".codes li"); await p.click(".btn.main"); await p.waitForSelector(".till");
  await p.api("POST", "/api/products", { name: "Roti", price: 6000, cost: 4000, barcode: "", category: "", track_stock: true, stock: 1, min_stock: 0 });
  await p.click(".tile >> text=Roti"); await p.click(".tile >> text=Roti"); await p.waitForSelector(".toasts .bad"); // only one in stock
  const [toast, bar] = [await p.locator(".toasts").boundingBox(), await p.locator(".peek").boundingBox()];
  assert.ok(toast.y + toast.height <= bar.y, `${toast.y + toast.height} is below ${bar.y}`);
});
test("a downloaded update takes over on opening, unless another window is open", async () => {
  await p.evaluate(() => navigator.serviceWorker.ready); await p.reload(); await p.waitForSelector(".till");
  const other = await p.context().newPage(); await other.goto(URL_); await other.waitForSelector(".finger");
  writeFileSync(SW, built.replace(/VERSION = "[^"]+"/, 'VERSION = "nota-next"'));
  await until(() => waiting(other), 15000, "update downloaded");
  await other.reload(); await other.waitForSelector(".finger"); assert.ok(await waiting(other), "left for the till that is open"); await other.close(); await sleep(500);
  await p.reload(); await until(async () => { const k = await cached(p); return k.includes("nota-next") && !k.includes(old); }, 10000, "new version in use");
  await p.waitForSelector(".till");
});
