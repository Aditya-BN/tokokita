// Adds a product from a photo, sells it, and checks that the printed receipt is one page of the right width.
import assert from "node:assert/strict";
import { test } from "node:test";
import { device, SETUP, start, URL_ } from "./helpers.mjs";
test("photograph a product, sell it, print it", { timeout: 90000 }, async () => {
  const t = await start(); try {
    const d = await device(t); await d.goto(`${URL_}/#setup=${SETUP}`); await d.fill("input >> nth=0", "Toko"); await d.fill("input >> nth=1", "A"); await d.click(".btn.main"); await d.waitForSelector(".codes li"); await d.click(".btn.main"); await d.waitForSelector(".till");
    t.google.g.ai.push('{"name":"INDOMIE GORENG 85G","category":"Makanan"}'); await d.click("text=Foto barang"); await d.waitForFunction(() => document.querySelector("dialog.camera video")?.readyState >= 2); await d.click(".snap");
    await d.waitForSelector("text=Nama dan kategori terisi. Cek"); assert.equal(await d.getByLabel("Nama", { exact: true }).inputValue(), "Indomie Goreng 85g"); await d.getByLabel("Harga jual").fill("3500");
    await d.click("dialog footer .main"); await d.waitForSelector(".toasts .bad"); await d.getByLabel("Stok awal").fill("5"); await d.click("dialog footer .main");
    await d.waitForSelector(".tile img"); await d.click(".tile .hit"); await d.keyboard.press("F4"); await d.waitForFunction(() => document.activeElement?.classList.contains("huge")); if (process.env.SHOT) await d.screenshot({ path: process.env.SHOT + "1.png" });
    await d.keyboard.press("Enter"); await d.waitForSelector(".paper"); await d.evaluate(() => { window.print = () => {}; }); await d.click("text=Cetak");
    const pdf = (await d.pdf({ preferCSSPageSize: true })).toString("latin1"); if (process.env.SHOT) (await import("node:fs")).writeFileSync(process.env.SHOT + ".pdf", pdf, "latin1");
    assert.equal(pdf.match(/\/Type\s*\/Page\b/g).length, 1); assert.ok(Math.abs(Number(/MediaBox\s*\[0 0 ([\d.]+)/.exec(pdf)[1]) - 164.4) < 2, "58 mm wide"); assert.deepEqual(d.errors, []);
  } finally { await t.stop(); }
});
