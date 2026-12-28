import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { after, before, test } from "node:test";
import { device, SETUP, sleep, start, until, URL_ } from "./helpers.mjs";
let t, owner, cashier, budi, codes;
const ids = {}, uid = () => crypto.randomUUID();
const sale = (items, o = {}) => ({ id: uid(), created_at: Date.now(), offline: false, items, discount: { type: "amount", value: 0 }, payment: "cash", note: "", expected: items.reduce((s, i) => s + i.price * i.qty, 0), tendered: 1e6, ...o });
before(async () => { t = await start(); }, { timeout: 120000 });
after(async () => { if (process.env.LOG) console.log(t.log()); await t?.stop(); });

test("setup refuses a wrong link, then creates the owner with a passkey", async () => {
  const x = await device(t); await x.goto(`${URL_}/#setup=wrong-token-12345`);
  await x.fill("input >> nth=0", "Toko X"); await x.fill("input >> nth=1", "Mallory"); await x.click(".btn.main");
  await x.waitForSelector(".toasts .bad"); assert.equal(t.sql("SELECT COUNT(*) n FROM users")[0].n, 0); await x.context().close();
  owner = await device(t); await owner.goto(`${URL_}/#setup=${SETUP}`);
  await owner.fill("input >> nth=0", "Toko Maju"); await owner.fill("input >> nth=1", "Aditya"); await owner.click(".btn.main");
  await owner.waitForSelector(".codes li"); codes = await owner.$$eval(".codes li", (l) => l.map((x) => x.textContent)); assert.equal(codes.length, 8);
  await owner.click(".btn.main"); await owner.waitForSelector(".till"); assert.ok(!owner.url().includes("setup"));
});
test("setup cannot run twice, even with the right token", async () => {
  const r = await fetch(`${URL_}/api/enroll/options`, { method: "POST", headers: { Origin: URL_, "Content-Type": "application/json" }, body: JSON.stringify({ kind: "setup", token: SETUP, name: "Eve", store: "Y" }) });
  assert.equal(r.status, 409);
});
test("an old setup link leads to sign-in once the shop is set up", async () => {
  const x = await device(t); await x.goto(`${URL_}/#setup=${SETUP}`);
  await x.waitForSelector(".finger", { timeout: 10000 }); assert.ok(!x.url().includes("setup")); await x.context().close();
});
test("nothing is readable or writable from outside", async () => {
  for (const p of ["products", "sales", "report?from=0&to=1", "people", "audit", "sheet", "backup/sales", "me", "vision"]) assert.equal((await fetch(`${URL_}/api/${p}`)).status, 401, p);
  const cookie = (await owner.context().cookies()).find((c) => c.name === "__Host-nota"); assert.ok(cookie.httpOnly && cookie.secure && cookie.sameSite === "Strict");
  assert.equal((await fetch(`${URL_}/api/products`, { headers: { Cookie: `__Host-nota=${cookie.value}` } })).status, 401, "cookie alone");
  const key = await owner.evaluate(() => sessionStorage.k);
  const evil = await fetch(`${URL_}/api/products`, { method: "POST", headers: { Origin: "https://evil.example", Cookie: `__Host-nota=${cookie.value}`, "X-Nota-Key": key, "Content-Type": "application/json" }, body: "{}" }); assert.equal(evil.status, 403, "other site");
  const h = (await fetch(URL_)).headers; assert.match(h.get("content-security-policy"), /default-src 'none'/); assert.match(h.get("strict-transport-security"), /max-age/);
});
test("made-up addresses get the free page and never reach the Worker", async () => {
  for (const p of ["/api", "/api/v1/users", "/api/graphql", "/api/.env", "/wp-login.php"]) {
    const r = await fetch(URL_ + p); assert.match(r.headers.get("content-type") ?? "", /text\/html/, p); await r.body.cancel();
    assert.equal((await fetch(URL_ + p, { method: "POST", headers: { Origin: URL_ } })).status, 405, `POST ${p}`);
  }
});
test("every route in the Worker is let through to it", () => {
  const list = JSON.parse(/"run_worker_first": (\[[^\]]*\])/.exec(readFileSync("wrangler.jsonc", "utf8"))[1]);
  const paths = ["/api/live", "/photo/x", ...[...readFileSync("worker/index.ts", "utf8").matchAll(/^ {2}\["[A-Z]+", "([^"]+)"/gm)].map((m) => m[1])];
  assert.ok(paths.length > 40);
  for (const p of paths) assert.ok(list.some((x) => (x.endsWith("*") ? p.startsWith(x.slice(0, -1)) : p === x)), `add ${p} to run_worker_first in wrangler.jsonc`);
});
test("owner adds products by form and CSV", async () => {
  await owner.click("[data-tab=stock]"); await owner.click(".bar .btn.main");
  const d = owner.locator("dialog");
  await d.getByLabel("Nama", { exact: true }).fill("Kopi susu"); await d.getByLabel("Barcode").fill("8991234567890"); await d.getByLabel("Harga jual").fill("8000"); await d.getByLabel("Harga modal").fill("5500"); await d.getByLabel("Stok awal").fill("10"); await d.getByLabel("Ingatkan").fill("3");
  await d.locator("footer .main").click(); await owner.waitForSelector(".goods >> text=Kopi susu");
  await owner.click(".bar .round"); await owner.click(".menu >> text=Impor CSV");
  await owner.setInputFiles("input[type=file]", { name: "x.csv", mimeType: "text/csv", buffer: Buffer.from("nama;barcode;kategori;harga_jual;harga_modal;stok;batas_minimum\nRoti;111222333;Makanan;Rp6.000;4.000;20;5\nTeh botol;444555666;Minuman;5000;3500;2;1\n=HYPERLINK(1);;;100;0;5;0\nRusak;;;abc;;;\n") });
  await owner.waitForSelector(".errors li"); assert.match(await owner.textContent(".errors"), /Baris 5/);
  await owner.click("dialog footer .main"); await owner.waitForSelector(".goods >> text=Teh botol");
  const { products } = await owner.api("GET", "/api/products"); assert.equal(products.length, 4);
  for (const p of products) ids[p.name] = p.id;
  assert.equal(products.find((p) => p.name === "Roti").price, 6000);
  assert.equal((await owner.api("POST", "/api/products", { name: "Dup", barcode: "111222333", price: 1 })).error, "barcode_taken");
});
test("a cashier joins through a one-time link and sees no cost prices", async () => {
  const { link } = await owner.api("POST", "/api/people", { name: "Budi" });
  cashier = await device(t, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await cashier.goto(link); await cashier.click(".btn.main"); await cashier.waitForSelector(".till");
  const again = await device(t); await again.goto(link); await again.click(".btn.main"); await again.waitForSelector(".toasts .bad"); await again.context().close();
  const { products } = await cashier.api("GET", "/api/products"); assert.ok(products.every((p) => !("cost" in p)));
  assert.doesNotMatch(await cashier.evaluate(() => localStorage.catalogue), /cost/); assert.doesNotMatch(await owner.evaluate(() => localStorage.catalogue), /cost/);
});
test("a cashier cannot reach any owner function", async () => {
  const p = ids.Roti;
  for (const [m, u, b] of [["POST", "/api/products", {}], ["PUT", `/api/products/${p}`, {}], ["POST", "/api/products/import", {}], ["POST", "/api/stock", {}], ["GET", "/api/stock/moves"], ["GET", `/api/products/${p}/photos`], ["POST", `/api/products/${p}/photos`, {}], ["DELETE", "/api/photos/abcdefghijkl"], ["PUT", "/api/photos/abcdefghijkl/vec", {}], ["POST", "/api/vision/learn", {}], ["POST", "/api/read/product", {}], ["POST", "/api/read/receipt", {}], ["POST", "/api/stock/delivery", {}], ["GET", "/api/report?from=0&to=1"], ["PUT", "/api/settings", {}], ["GET", "/api/people"], ["POST", "/api/people", {}], ["POST", `/api/people/${uid()}/device`], ["POST", `/api/people/${uid()}/active`], ["DELETE", "/api/devices/x"], ["POST", "/api/recovery"], ["GET", "/api/audit"], ["GET", "/api/backup/sales"], ["GET", "/api/backup/stamp"], ["POST", "/api/backup/stamp"], ["POST", `/api/restore/${uid()}/0`, {}], ["POST", `/api/restore/${uid()}`, {}], ["GET", "/api/sheet"], ["POST", "/api/sheet", {}], ["POST", "/api/sheet/script"], ["POST", "/api/sheet/rebuild"], ["DELETE", "/api/sheet"], ["POST", `/api/sales/${uid()}/void`, {}], ["POST", `/api/held/${uid()}/approve`], ["POST", `/api/held/${uid()}/reject`]])
    assert.equal((await cashier.api(m, u, b)).status, 403, `${m} ${u}`);
});
test("Google Sheets connects through the pasted script, and explains each setup mistake", async () => {
  const link = "https://script.google.com/macros/s/AKfycbTestTestTestTestTest_123/exec", go = (l = link) => owner.api("POST", "/api/sheet", { link: l });
  const { script } = await owner.api("POST", "/api/sheet/script"), g = t.google.g;
  assert.equal((await go("https://evil.example/macros/s/AKfycbTestTestTestTestTest_123/exec")).error, "script_link");
  assert.equal((await go("https://script.google.com/macros/s/AKfycbTestTestTestTestTest_123/dev")).error, "script_link");
  g.script = script.replace(/KEY = '.{6}/, "KEY = 'wrong!"); assert.equal((await go()).error, "script_key"); g.script = script;
  g.service = false; assert.equal((await go()).error, "script_service"); g.service = true;
  g.open = false; assert.equal((await go()).error, "script_access"); g.open = true;
  assert.equal(JSON.parse(t.google.run(JSON.stringify({ body: JSON.stringify({ at: Date.now(), requests: [] }), sign: "x" }))).error, "key", "a stranger who finds the URL gets nothing");
  await owner.click("[data-tab=more]"); await owner.click(".menu >> text=Google Sheets"); await owner.click(".steps .btn"); await owner.waitForSelector(".steps textarea"); assert.equal(await owner.inputValue(".steps textarea"), script);
  await owner.getByLabel("URL aplikasi web").fill(link); await owner.click(".sheet-body .btn.main"); await owner.waitForSelector("text=Test Sheet"); await owner.keyboard.press("Escape");
  await until(() => t.google.rows(910003).filter(Boolean).length === 5, 12000, "stock tab"); assert.equal(t.google.rows(910003)[4][0], "=HYPERLINK(1)");
  assert.equal(t.google.rows(910004).length, 5);
});
test("a sale through the screens: scanner gun, cash, change, receipt, live stock, sheet", async () => {
  await owner.click("[data-tab=sell]");
  await owner.keyboard.type("8991234567890", { delay: 5 }); await owner.keyboard.press("Enter");
  await owner.click(".tile >> text=Roti"); await owner.click(".tile >> text=Roti");
  assert.match(await owner.textContent(".nota .sum strong"), /Rp20\.000/);   await owner.keyboard.press("F4"); await owner.getByLabel("Uang diterima").fill("50000"); assert.match(await owner.textContent(".change"), /30\.000/); assert.match(await owner.textContent("dialog .words"), /dua puluh ribu rupiah/);
  await owner.keyboard.press("Enter"); await owner.waitForSelector(".paper"); const paper = await owner.textContent(".paper");
  assert.match(paper, /Toko Maju/); assert.match(paper, /-0001/); assert.match(paper, /Kembalian30\.000/);
  await cashier.waitForFunction(() => JSON.parse(localStorage.catalogue).find((p) => p.name === "Roti").stock === 18, null, { timeout: 5000 });
  const t0 = Date.now(); await until(() => t.google.rows(910001).length === 2, 8000, "sheet sale"); console.log("   sheet updated", Date.now() - t0, "ms after the receipt check");
  assert.equal(t.google.rows(910001)[1][8], 20000); assert.equal(t.google.rows(910002).length, 3); assert.equal(t.google.rows(910003)[ids.Roti][5], 18);
  await owner.click("dialog footer .main");
});
test("the server sets prices, limits discounts and refuses to oversell", async () => {
  const p = ids["Teh botol"];
  assert.equal((await cashier.api("POST", "/api/sales", sale([{ id: p, qty: 1, price: 1 }]))).error, "price_changed");
  assert.equal((await cashier.api("POST", "/api/sales", sale([{ id: p, qty: 1, price: 5000 }], { discount: { type: "percent", value: 50 }, expected: 2500 }))).error, "discount_limit");
  assert.equal((await cashier.api("POST", "/api/sales", sale([{ id: p, qty: 3, price: 5000 }]))).error, "out_of_stock");
  assert.equal((await cashier.api("POST", "/api/sales", sale([{ id: p, qty: -1, price: 5000 }]))).status, 400);
  assert.equal((await cashier.api("POST", "/api/sales", sale([{ id: p, qty: 1, price: 5000 }], { tendered: 100 }))).status, 400);
  const r = await Promise.all(Array.from({ length: 6 }, () => cashier.api("POST", "/api/sales", sale([{ id: p, qty: 1, price: 5000 }]))));
  assert.equal(r.filter((x) => x.status === 200).length, 2, "two left, six at once"); assert.equal(t.sql(`SELECT stock FROM products WHERE id=${p}`)[0].stock, 0);
});
test("sending the same sale twice records it once", async () => {
  const s = sale([{ id: ids.Roti, qty: 1, price: 6000 }]), r = await Promise.all([1, 2, 3].map(() => cashier.api("POST", "/api/sales", s)));
  assert.equal(new Set(r.map((x) => x.sale?.number)).size, 1); assert.equal(t.sql(`SELECT COUNT(*) n FROM sales WHERE id='${s.id}'`)[0].n, 1);
  assert.equal((await owner.api("POST", "/api/sales", s)).status, 409); assert.equal(t.sql(`SELECT stock FROM products WHERE id=${ids.Roti}`)[0].stock, 17);
});
test("a cashier sees only their own sales", async () => {
  const all = (await owner.api("GET", "/api/sales")).sales, mine = (await cashier.api("GET", "/api/sales")).sales;
  assert.ok(all.length > mine.length); const other = all.find((s) => s.user_name === "Aditya"); assert.equal((await cashier.api("GET", `/api/sales/${other.id}`)).status, 404);
});
test("voiding restores stock once and adds a negative row to the sheet", async () => {
  const s = (await owner.api("GET", "/api/sales")).sales.find((x) => x.user_name === "Aditya"), n = t.google.rows(910001).length;
  const r = await Promise.all([1, 2].map(() => owner.api("POST", `/api/sales/${s.id}/void`, { reason: "salah input" }))); assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
  assert.equal(t.sql(`SELECT stock FROM products WHERE id=${ids.Roti}`)[0].stock, 19);
  await until(() => t.google.rows(910001).some((x) => x?.[8] === -20000), 9000, `void row (${n})`);
});
test("goods in, recount, damaged", async () => {
  const p = ids["Kopi susu"];
  assert.equal((await owner.api("POST", "/api/stock", { product_id: p, type: "receive", qty: 5, cost: 5600 })).stock, 15);
  assert.equal((await owner.api("POST", "/api/stock", { product_id: p, type: "count", qty: 12 })).stock, 12);
  assert.equal((await owner.api("POST", "/api/stock", { product_id: p, type: "damaged", qty: 2 })).stock, 10);
  assert.equal((await owner.api("POST", "/api/stock", { product_id: p, type: "damaged", qty: 99 })).error, "out_of_stock");
  const bad = t.sql("SELECT p.name,p.stock,(SELECT SUM(qty) FROM stock_moves WHERE product_id=p.id) s FROM products p WHERE p.stock<>COALESCE((SELECT SUM(qty) FROM stock_moves WHERE product_id=p.id),0)"); assert.deepEqual(bad, [], "stock equals the sum of its history");
});
test("the sheet survives outages and lost replies without duplicates", async () => {
  t.google.g.dropReply = 1; await cashier.api("POST", "/api/sales", sale([{ id: ids.Roti, qty: 1, price: 6000 }])); await sleep(2500);
  t.google.g.fail = 1; await cashier.api("POST", "/api/sales", sale([{ id: ids.Roti, qty: 1, price: 6000 }]));
  const want = t.sql("SELECT (SELECT COUNT(*) FROM sales)+(SELECT COUNT(*) FROM sales WHERE voided_at IS NOT NULL) n")[0].n;
  await until(() => t.sql("SELECT COUNT(*) n FROM outbox")[0].n === 0 && t.google.rows(910001).length === want + 1, 40000, "catch up");
  const nos = t.google.rows(910001).slice(1).map((r) => r[1] + r[2]); assert.equal(new Set(nos).size, nos.length);
  await owner.api("POST", "/api/sheet/rebuild"); await sleep(1500); await until(() => t.sql("SELECT COUNT(*) n FROM outbox")[0].n === 0, 20000, "rebuild"); assert.equal(t.google.rows(910001).filter(Boolean).length, want + 1);
});
test("cash drawer: blind count for the cashier, difference on closing", async () => {
  const o = await cashier.api("POST", "/api/shift/open", { opening_cash: 100000 }); assert.ok(!("cash_sales" in o.shift)); assert.equal((await cashier.api("POST", "/api/shift/open", { opening_cash: 1 })).error, "shift_open");
  await cashier.api("POST", "/api/sales", sale([{ id: ids.Roti, qty: 2, price: 6000 }])); await cashier.api("POST", "/api/sales", sale([{ id: ids.Roti, qty: 1, price: 6000 }], { payment: "qris" }));
  await cashier.api("POST", "/api/shift/cash", { amount: -5000, note: "beli es" });
  const c = await cashier.api("POST", "/api/shift/close", { counted_cash: 106000, note: "" }); assert.equal(c.shift.expected_cash, 107000);
});
test("reports add up", async () => {
  const r = await owner.api("GET", `/api/report?from=${Date.now() - 86400000}&to=${Date.now() + 1000}`), x = t.sql("SELECT SUM(total) s,COUNT(*) n FROM sales WHERE voided_at IS NULL")[0], c = t.sql("SELECT SUM(i.cost*i.qty) c FROM sale_items i JOIN sales s ON s.id=i.sale_id WHERE s.voided_at IS NULL")[0].c;
  assert.equal(r.sum.total, x.s); assert.equal(r.sum.n, x.n); assert.equal(r.sum.profit, x.s - c); assert.equal(r.buckets.reduce((a, b) => a + b.total, 0), x.s);
});
const JPEG = "/9j/4AAQSkZJRgABAQAAAQABAAD/" + "A".repeat(400), VEC = "A".repeat(704);
test("photos: checked on the way in, unguessable on the way out, first one becomes the cover", async () => {
  const p = ids.Roti, up = (o) => owner.api("POST", `/api/products/${p}/photos`, { image: JPEG, vec: VEC, ...o });
  assert.equal((await up({ image: btoa("<svg onload=alert(1)>".repeat(20)) })).status, 400); assert.equal((await up({ vec: "short" })).status, 400); assert.equal((await up({ image: JPEG + "A".repeat(90000) })).status, 400);
  const { key } = await up(); await up({ vec: null });
  const r = await fetch(`${URL_}/photo/${key}`); assert.equal(r.headers.get("content-type"), "image/jpeg"); assert.match(r.headers.get("content-security-policy"), /sandbox/);
  assert.equal((await fetch(`${URL_}/photo/${key.slice(0, -1)}A`)).status, 404);
  assert.equal((await cashier.api("GET", "/api/products")).products.find((x) => x.id === p).photo, key);
  const v = await cashier.api("GET", "/api/vision"); assert.equal(v.refs.length, 2); assert.ok(!JSON.stringify(v).includes("cost"));
  for (let i = 0; i < 8; i++) await owner.api("POST", "/api/vision/learn", { product_id: p, vec: VEC }); assert.equal(t.sql("SELECT COUNT(*) n FROM product_photos WHERE image IS NULL")[0].n, 6, "learned views are capped");
  await owner.api("DELETE", `/api/photos/${key}`); assert.notEqual((await owner.api("GET", "/api/products")).products.find((x) => x.id === p).photo, key); assert.equal((await fetch(`${URL_}/photo/${key}`)).status, 404);
});
test("reading a supplier receipt: printed numbers, a backup model, and a daily cap", async () => {
  const ai = t.google.g.ai, go = () => owner.api("POST", "/api/read/receipt", { image: JPEG });
  ai.push("not json at all", '```json\n{"lines":[{"name":"Kopi susu 200ml","qty":"40","unit":"pcs","unit_price":"2.850","total":"114.000"},{"name":"Aqua (isi 24)","qty":"2 dus","unit":"","unit_price":"Rp 46.500,00","total":"93.000"},{"name":"Buram","qty":"3","unit":"pcs","unit_price":"1.000","total":"9.000"},{"name":"","qty":"1"}]}\n```');
  const { lines } = await go(); assert.deepEqual(lines.map((l) => [l.qty, l.price, l.sure]), [[40, 2850, true], [2, 46500, true], [3, 1000, false]]);
  assert.equal(lines[1].unit, "dus"); assert.equal((await go()).error, "ai_failed"); t.sql("UPDATE counters SET value=250 WHERE name LIKE 'ai:%'"); assert.equal((await go()).error, "ai_quota");
});
test("goods in from one delivery is all or nothing, and safe to send twice", async () => {
  const p = ids["Teh botol"], before = t.sql(`SELECT stock FROM products WHERE id=${p}`)[0].stock, id = uid(), lines = [{ product_id: p, qty: 24, cost: 3600 }, { product_id: null, name: "Aqua 600ml", category: "", barcode: "", price: 4000, qty: 48, cost: 1938 }];
  assert.equal((await owner.api("POST", "/api/stock/delivery", { id: uid(), note: "", lines: [...lines, { product_id: 99999, qty: 1, cost: 1 }] })).status, 409); assert.equal(t.sql(`SELECT stock FROM products WHERE id=${p}`)[0].stock, before);
  for (let i = 0; i < 2; i++) assert.equal((await owner.api("POST", "/api/stock/delivery", { id, note: "SR-1", lines })).status, 200);
  assert.equal(t.sql(`SELECT stock FROM products WHERE id=${p}`)[0].stock, before + 24); assert.deepEqual(t.sql("SELECT stock,cost,price FROM products WHERE name='Aqua 600ml'"), [{ stock: 48, cost: 1938, price: 4000 }]);
  assert.deepEqual(t.sql("SELECT p.name FROM products p WHERE p.stock<>COALESCE((SELECT SUM(qty) FROM stock_moves WHERE product_id=p.id),0)"), []);
  await until(() => t.google.rows(910003).some((r) => r?.[0] === "Aqua 600ml" && r[5] === 48), 9000, "sheet");
});
test("on a phone, a held nota can be resumed while the cart is empty", async () => {
  await cashier.tap(".tile >> text=Roti"); await cashier.tap(".peek-open"); await cashier.tap(".nota footer .chip >> text=Tahan"); await cashier.tap(".nota .only-phone");
  await cashier.tap(".peek >> text=Nota ditahan"); await cashier.tap("dialog .menu button"); await cashier.waitForSelector(".nota .lines li >> text=Roti");
  assert.equal(await cashier.evaluate(() => JSON.parse(localStorage.held).length), 0); await cashier.tap(".nota .step button >> nth=0"); await cashier.tap(".nota .only-phone"); await cashier.waitForSelector(".peek", { state: "detached" });
});
test("selling carries on without internet and syncs later, flagged when something differs", async () => {
  await cashier.evaluate(() => navigator.serviceWorker.ready); await cashier.context().setOffline(true); await cashier.waitForSelector(".strip");
  await cashier.tap(".tile >> text=Roti"); await cashier.tap(".peek-pay"); for (const k of ["1", "0", "000"]) await cashier.tap(`.pad button[aria-label="${k}"]`); assert.match(await cashier.textContent(".change"), /4\.000/); await cashier.tap("dialog footer .main"); await cashier.waitForSelector(".paper");
  assert.match(await cashier.textContent(".paper"), /Belum terkirim/); await cashier.tap("dialog footer .main");
  await owner.api("PUT", `/api/products/${ids.Roti}`, { name: "Roti", barcode: "111222333", category: "Makanan", price: 7000, cost: 4000, min_stock: 5, track_stock: true });
  // Close and reopen the app with no internet: the device checks the fingerprint by itself.
  await cashier.evaluate(() => sessionStorage.clear()); await cashier.reload(); await cashier.waitForSelector(".till", { timeout: 8000 }); assert.equal(await cashier.evaluate(() => JSON.parse(localStorage.queue).length), 1);
  await cashier.context().setOffline(false); await cashier.waitForFunction(() => navigator.onLine); await cashier.tap(".strip button"); await cashier.waitForFunction(() => localStorage.queue === "[]", null, { timeout: 8000 });
  const s = t.sql("SELECT total,flags,offline FROM sales WHERE offline=1"); assert.equal(s.length, 1); assert.equal(s[0].total, 6000); assert.match(s[0].flags, /price/);
});
test("a server failure keeps the sale on the device and sends it later", async () => {
  await cashier.route("**/api/sales", (r) => (r.request().method() === "POST" ? r.fulfill({ status: 500, json: { error: "server" } }) : r.continue()));
  const n = t.sql("SELECT COUNT(*) n FROM sales")[0].n; await cashier.tap(".tile >> text=Roti"); await cashier.tap(".peek-open"); await cashier.tap(".nota .btn.main"); await cashier.tap("text=QRIS"); await cashier.tap("dialog footer .main"); await cashier.waitForSelector(".paper"); await cashier.tap("dialog footer .main");
  assert.equal(await cashier.evaluate(() => JSON.parse(localStorage.queue).length), 1); await cashier.unroute("**/api/sales");
  await cashier.tap("[data-tab=sales]"); await cashier.tap(".unsent .btn"); await cashier.waitForFunction(() => localStorage.queue === "[]", null, { timeout: 8000 }); assert.equal(t.sql("SELECT COUNT(*) n FROM sales")[0].n, n + 1);
});
// Cloudflare's daily limit answers with its own page, and a Wi-Fi sign-in page can even answer 200. Neither came from the app.
for (const status of [429, 200]) test(`a ${status} page that isn't the app's own answer keeps the sale on the device and sends it later`, async () => {
  const waiting = () => cashier.evaluate(() => JSON.parse(localStorage.queue)), n = t.sql("SELECT COUNT(*) n FROM sales")[0].n;
  await cashier.route("**/api/sales", (r) => (r.request().method() === "POST" ? r.fulfill({ status, contentType: "text/html", body: "<!doctype html><title>Error 1027</title>" }) : r.continue()));
  await cashier.tap("[data-tab=sell]"); await cashier.tap(".tile >> text=Roti"); await cashier.tap(".peek-open"); await cashier.tap(".nota .btn.main"); await cashier.tap("text=QRIS"); await cashier.tap("dialog footer .main");
  await cashier.waitForSelector(".paper", { timeout: 5000 }); await cashier.tap("dialog footer .main"); assert.equal((await waiting()).length, 1);
  // Sending while the page is still in the way must neither drop the sale nor mark it as refused.
  await cashier.tap("[data-tab=sales]"); const listed = cashier.waitForResponse("**/api/products"); await cashier.tap(".unsent .btn"); await listed;
  const q = await waiting(); assert.equal(q.length, 1); assert.equal(q[0].error, undefined);
  await cashier.unroute("**/api/sales"); await cashier.tap(".unsent .btn"); await cashier.waitForFunction(() => localStorage.queue === "[]", null, { timeout: 8000 }); assert.equal(t.sql("SELECT COUNT(*) n FROM sales")[0].n, n + 1);
});
test("an invented offline price or discount waits for the owner and counts only once approved", async () => {
  const p = ids.Roti, price = 7000, send = (o, x = {}) => { const s = sale([{ id: p, qty: 1, price: 1, ...o }], { offline: true, ...x }); return cashier.api("POST", "/api/sales", s).then((r) => ({ ...r, s })); };
  const state = () => t.sql(`SELECT (SELECT COUNT(*) FROM sales) n,(SELECT stock FROM products WHERE id=${p}) stock,(SELECT COUNT(*) FROM held_sales WHERE decided_at IS NULL) held`)[0], a = state();
  const fake = await send({}); assert.equal(fake.status, 200); assert.equal(fake.held, true); assert.equal((await cashier.api("POST", "/api/sales", fake.s)).held, true, "sent twice");
  assert.equal((await owner.api("POST", "/api/sales", fake.s)).status, 409); assert.deepEqual(state(), { ...a, held: 1 });
  // Roti was 6000 until a moment ago, so a till that was offline may still say so. Eight days later it may not.
  assert.ok((await send({ price: 6000 })).sale.number); t.sql(`UPDATE product_prices SET until=until-8*86400000 WHERE product_id=${p}`); const stale = await send({ price: 6000 }); assert.equal(stale.held, true);
  const cut = await send({ price }, { discount: { type: "amount", value: 6999 }, expected: 1 }); assert.equal(cut.held, true);
  const mine = (await cashier.api("GET", "/api/held")).sales; assert.equal(mine.length, 3); assert.ok(!JSON.stringify(mine).includes("cost"));
  await owner.click("[data-tab=sales]"); await owner.click(".held .cell >> text=Rp6.000"); assert.match(await owner.textContent("dialog"), /harga toko Rp7\.000/); await owner.click("dialog footer .main"); await owner.waitForSelector("dialog", { state: "detached" });
  assert.deepEqual(state(), { n: a.n + 2, stock: a.stock - 2, held: 2 }); assert.deepEqual(t.sql(`SELECT user_name,total,offline,flags FROM sales WHERE id='${stale.s.id}'`), [{ user_name: "Budi", total: 6000, offline: 1, flags: "price" }]);
  assert.equal((await owner.api("POST", `/api/held/${fake.s.id}/reject`)).status, 200); assert.equal((await owner.api("POST", `/api/held/${fake.s.id}/approve`)).error, "held_done"); assert.equal((await cashier.api("POST", "/api/sales", fake.s)).held, true);
  const both = await Promise.all([1, 2].map(() => owner.api("POST", `/api/held/${cut.s.id}/approve`))); assert.deepEqual(both.map((x) => x.sale?.total), [1, 1]);
  assert.deepEqual(state(), { n: a.n + 3, stock: a.stock - 3, held: 0 }); assert.equal(t.sql("SELECT COUNT(*) n FROM held_sales")[0].n, 3, "nothing is deleted");
  assert.deepEqual(t.sql("SELECT p.name FROM products p WHERE p.stock<>COALESCE((SELECT SUM(qty) FROM stock_moves WHERE product_id=p.id),0)"), []); await owner.waitForSelector(".held", { state: "detached", timeout: 5000 });
});
test("the app locks, and opening it asks for the fingerprint by itself", async () => {
  await owner.evaluate(() => sessionStorage.clear()); await owner.reload(); await owner.waitForSelector(".till", { timeout: 8000 });
  await owner.verified(false); await owner.evaluate(() => sessionStorage.clear()); await owner.reload(); await owner.waitForSelector(".finger:not([disabled])"); await sleep(800); assert.equal(await owner.$(".till"), null, "a failed fingerprint stays out");
  await owner.verified(true); await owner.click(".finger"); await owner.waitForSelector(".till");
});
test("a till that locks at the daily limit unlocks offline, sells, and sends after a real sign-in", async () => {
  const limit = (r) => r.fulfill({ status: 429, contentType: "text/html", body: "<!doctype html><title>Error 1027</title>" }), n = t.sql("SELECT COUNT(*) n FROM sales")[0].n;
  await owner.evaluate(() => { sessionStorage.clear(); }); await owner.route("**/api/**", limit); await owner.reload();
  await owner.waitForSelector(".till", { timeout: 8000 }); await owner.waitForSelector(".strip button");
  await owner.click(".tile >> text=Roti"); await owner.keyboard.press("F4"); await owner.click("text=QRIS"); await owner.click("dialog footer .main"); await owner.waitForSelector(".paper", { timeout: 5000 }); await owner.click("dialog footer .main");
  // Signing in while the limit lasts says so and leaves the open till alone.
  await owner.click(".strip button"); await owner.waitForSelector(".toasts .bad"); assert.ok(await owner.$(".till")); assert.equal(await owner.evaluate(() => JSON.parse(localStorage.queue).length), 1);
  await owner.unroute("**/api/**", limit); await owner.click(".strip button"); await owner.waitForFunction(() => localStorage.queue === "[]", null, { timeout: 8000 }); assert.equal(t.sql("SELECT COUNT(*) n FROM sales")[0].n, n + 1);
});
test("sensitive actions ask again after ten minutes", async () => {
  t.sql("UPDATE sessions SET auth_at=auth_at-700000"); assert.equal((await owner.api("POST", "/api/recovery")).error, "confirm_again");
  await owner.click("[data-tab=more]"); await owner.click(".entry b:text-is('Toko')"); await owner.getByLabel("Diskon tertinggi").fill("10"); await owner.click("dialog footer .main"); await owner.waitForSelector("dialog", { state: "detached" }); assert.equal(t.sql("SELECT value FROM settings WHERE key='cashier_discount'")[0].value, "10");
});
test("disabling a cashier signs them out at once", async () => {
  const { users } = await owner.api("GET", "/api/people"), b = users.find((u) => u.name === "Budi"); await owner.api("POST", `/api/people/${b.id}/active`, { active: false });
  await cashier.waitForSelector(".finger", { timeout: 5000 }); await sleep(1500); assert.equal(await cashier.$(".till"), null);
});
test("a cashier can become an owner, and gets recovery codes on signing in again", async () => {
  budi = (await owner.api("GET", "/api/people")).users.find((u) => u.name === "Budi").id; await owner.api("POST", `/api/people/${budi}/active`, { active: true });
  assert.equal((await owner.api("POST", `/api/people/${budi}/role`, { role: "owner" })).status, 200);
  await cashier.click(".finger"); await cashier.waitForSelector(".codes li"); await cashier.click(".btn.main"); await cashier.waitForSelector(".app");
  assert.equal((await cashier.api("GET", "/api/people")).status, 200);
});
test("two owners removing each other at once leaves one, and nobody can remove themselves", async () => {
  const me = (await owner.api("GET", "/api/people")).users.find((u) => u.name === "Aditya").id, off = (p, id) => p.api("POST", `/api/people/${id}/active`, { active: false });
  assert.equal((await off(owner, me)).error, "own_account");
  const { link } = await owner.api("POST", "/api/people", { name: "Sari", role: "owner" }), sari = await device(t); await sari.goto(link); await sari.click(".btn.main"); await sari.waitForSelector(".codes li");
  const id = (await sari.api("GET", "/api/people")).users.find((u) => u.name === "Sari").id;
  // Sari's request is let in, but its last byte arrives only after Budi has removed her.
  const headers = { Origin: URL_, "Content-Type": "application/json", "X-Nota-Key": await sari.evaluate(() => sessionStorage.k), Cookie: (await sari.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; ") };
  const slow = request(`${URL_}/api/people/${budi}/active`, { method: "POST", headers }), answer = new Promise((ok, no) => slow.on("response", (r) => { r.resume(); ok(r.statusCode); }).on("error", no));
  slow.write('{"active":false'); await sleep(700); assert.equal((await off(cashier, id)).status, 200); slow.end("}");
  assert.equal(await answer, 401); assert.equal((await cashier.api("GET", "/api/people")).status, 200, "Budi is still an owner"); await sari.context().close();
});
test("a recovery code works once and ends other sessions", async () => {
  const n = await device(t); await n.goto(URL_); await n.click("text=kode pemulihan"); await n.fill("input", codes[0].toLowerCase()); await n.click(".btn.main"); await n.waitForSelector(".till");
  await owner.waitForSelector(".finger", { timeout: 5000 }).catch(() => {}); 
  const m = await device(t); await m.goto(URL_); await m.click("text=kode pemulihan"); await m.fill("input", codes[0]); await m.click(".btn.main"); await m.waitForSelector(".toasts .bad"); assert.deepEqual(n.errors, []);
});
test("no script errors or blocked resources on any device", () => { assert.deepEqual(owner.errors, []); assert.deepEqual(cashier.errors, []); });
