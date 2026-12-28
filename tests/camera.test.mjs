// Points a pretend camera at a drawn EAN-13 barcode and checks it lands on the nota.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
const CODE = "8991234567890".slice(0, 12);
const check = (10 - [...CODE].reduce((s, d, i) => s + d * (i % 2 ? 3 : 1), 0) % 10) % 10, full = CODE + check;
const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"], inv = (s) => [...s].map((b) => 1 - b).join(""), R = L.map(inv), G = R.map((s) => [...s].reverse().join(""));
const P = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"][full[0]];
const bits = "101" + [...full.slice(1, 7)].map((d, i) => (P[i] === "L" ? L : G)[d]).join("") + "01010" + [...full.slice(7)].map((d) => R[d]).join("") + "101";
const W = 640, H = 480, px = Buffer.alloc(W * H, 235);
for (let y = 140; y < 340; y++) for (let i = 0; i < 95; i++) if (bits[i] === "1") for (let k = 0; k < 4; k++) px[y * W + 130 + i * 4 + k] = 25;
writeFileSync("/tmp/ean.pgm", Buffer.concat([Buffer.from(`P5 ${W} ${H} 255\n`), px]));
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-loop", "1", "-i", "/tmp/ean.pgm", "-t", "2", "-r", "10", "-pix_fmt", "yuv420p", "/tmp/ean.y4m"]);
process.env.CAM = "/tmp/ean.y4m";
const { start, device, SETUP, URL_, sleep } = await import("./helpers.mjs");
test("camera scan adds the product, once while it stays in view", { timeout: 90000 }, async () => {
  const t = await start(); try {
    const p = await device(t); await p.goto(`${URL_}/#setup=${SETUP}`); await p.fill("input >> nth=0", "T"); await p.fill("input >> nth=1", "A"); await p.click(".btn.main"); await p.waitForSelector(".codes"); await p.click(".btn.main"); await p.waitForSelector(".till");
    await p.api("POST", "/api/products", { name: "Dari kamera", barcode: full, price: 1500, stock: 9 }); await p.waitForSelector(".tile");
    await p.click(".find .btn.main"); await p.waitForFunction(() => /ditambahkan/.test(document.querySelector(".toasts")?.textContent), null, { timeout: 20000 }); await sleep(2500);
    assert.equal(await p.textContent(".tile .q"), "1"); assert.deepEqual(p.errors, []);
  } finally { await t.stop(); }
});
