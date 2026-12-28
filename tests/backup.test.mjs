// Backs up a shop through the screens and restores it, into the same shop and into a brand new one.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { device, SETUP, start, until, URL_ } from "./helpers.mjs";
const uid = () => crypto.randomUUID(), JPEG = "/9j/4AAQSkZJRgABAQAAAQABAAD/" + "A".repeat(400), VEC = "A".repeat(704);
const sale = (id, price, qty = 1, o = {}) => ({ id: uid(), created_at: Date.now(), offline: false, items: [{ id, qty, price }], discount: { type: "amount", value: 0 }, payment: "cash", note: "", expected: price * qty, tendered: 1e6, ...o });
const DATA = ["users", "products", "sales", "sale_items", "held_sales", "stock_moves", "shifts", "cash_moves", "audit", "product_photos"];
/** Reads the local database file itself, which is far quicker than starting wrangler for every look. */
function reader(t) {
  const dir = join(t.dir, "v3/d1/miniflare-D1DatabaseObject"), file = readdirSync(dir).find((x) => /^[0-9a-f]{64}\.sqlite$/.test(x));
  t.sql = (q) => { const db = new DatabaseSync(join(dir, file), { readOnly: true }); try { return db.prepare(q).all().map((r) => ({ ...r })); } finally { db.close(); } };
}
async function shop(t, store) {
  reader(t); const d = await device(t); await d.goto(`${URL_}/#setup=${SETUP}`); await d.fill("input >> nth=0", store); await d.fill("input >> nth=1", "Aditya"); await d.click(".btn.main"); await d.waitForSelector(".codes li"); await d.click(".btn.main"); await d.waitForSelector(".till"); return d;
}
const open = async (d) => { await d.click("[data-tab=more]"); await d.click(".entry b:text-is('Cadangan')"); await d.waitForSelector("dialog"); };
const download = async (d, click) => { const [f] = await Promise.all([d.waitForEvent("download"), click()]); let s = ""; for await (const c of await f.createReadStream()) s += c; return { name: f.suggestedFilename(), data: JSON.parse(s) }; };
const pick = (d, data) => d.setInputFiles("dialog input[type=file]", { name: "x.json", mimeType: "application/json", buffer: Buffer.from(typeof data === "string" ? data : JSON.stringify(data)) });
const dump = (t, table) => t.sql(`SELECT ${table === "product_photos" ? "key,product_id,hex(image) image,vec,created_at" : "*"} FROM ${table} ORDER BY 1,2`);

test("a backup holds the whole shop and restores all or nothing", { timeout: 90000 }, async () => {
  let t = await start(), file, before, budi, held; try {
    const d = await shop(t, "Toko Maju"), roti = (await d.api("POST", "/api/products", { name: "Roti", barcode: "111", category: "Makanan", price: 6000, cost: 4000, stock: 20 })).id, teh = (await d.api("POST", "/api/products", { name: "Teh", price: 5000, cost: 3000, stock: 9 })).id;
    await d.api("POST", "/api/people", { name: "Budi" }); budi = (await d.api("GET", "/api/people")).users.find((u) => u.name === "Budi").id;
    // Budi sends two offline sales at invented prices. One is refused, one still waits.
    const b = await device(t); await b.goto((await d.api("POST", `/api/people/${budi}/device`)).link); await b.click(".btn.main"); await b.waitForSelector(".till");
    const no = sale(roti, 2, 1, { offline: true }); held = sale(roti, 1, 2, { offline: true, note: "a\u0007b" }); for (const x of [no, held]) assert.equal((await b.api("POST", "/api/sales", x)).held, true);
    await b.context().close(); assert.equal((await d.api("POST", `/api/held/${no.id}/reject`)).status, 200);
    await d.api("PUT", "/api/settings", { store_name: "Toko Maju", store_address: "Jl. Mawar 1", store_phone: "", receipt_footer: "Sampai jumpa", lang: "id", tz: 7, tax_rate: 1100, tax_inclusive: true, allow_negative: false, cashier_discount: 7, lock_minutes: 5 });
    await d.api("POST", "/api/shift/open", { opening_cash: 50000 }); await d.api("POST", "/api/shift/cash", { amount: -2000, note: "beli es" });
    for (let i = 0; i < 3; i++) assert.equal((await d.api("POST", "/api/sales", sale(roti, 6000, i + 1))).status, 200);
    const v = await d.api("POST", "/api/sales", sale(teh, 5000)); await d.api("POST", `/api/sales/${v.sale.id}/void`, { reason: "salah input" });
    for (let i = 0; i < 6; i++) await d.api("POST", `/api/products/${roti}/photos`, { image: JPEG, vec: i ? VEC : null }); await d.api("POST", "/api/vision/learn", { product_id: teh, vec: VEC });

    await open(d); file = await download(d, () => d.click("dialog footer .main")); const f = file.data;
    for (const x of DATA) { const c = t.sql(`SELECT name FROM pragma_table_info('${x}')`).map((r) => r.name).sort(); assert.ok(f[x].length, x); assert.deepEqual(Object.keys(f[x][0]).sort(), c, `every column of ${x}`); }
    assert.equal(f.product_photos.length, 7); assert.equal(f.product_photos[0].image, Buffer.from(JPEG, "base64").toString("base64")); assert.equal(f.settings.tax_rate, 1100);
    const secrets = [...t.sql("SELECT id v FROM credentials"), ...t.sql("SELECT public_key v FROM credentials"), ...t.sql("SELECT code_hash v FROM recovery_codes"), ...t.sql("SELECT key_hash v FROM sessions"), ...t.sql("SELECT token_hash v FROM invites")];
    assert.ok(secrets.length > 10); for (const { v } of secrets) assert.ok(!JSON.stringify(f).includes(v), "no sign-in secret in the file");
    before = Object.fromEntries(DATA.map((x) => [x, dump(t, x)]));

    // The same shop, after a bad import and a disabled cashier.
    await d.api("PUT", `/api/products/${roti}`, { name: "Rusak", barcode: "", category: "", price: 1, cost: 1, min_stock: 0, track_stock: true }); await d.api("POST", "/api/products", { name: "Salah", barcode: "111", price: 1, stock: 3 });
    await d.api("DELETE", `/api/photos/${f.product_photos[0].key}`); await d.api("POST", `/api/people/${budi}/active`, { active: false });
    const log = t.sql("SELECT COUNT(*) n FROM audit")[0].n, state = () => JSON.stringify(DATA.filter((x) => x !== "audit").map((x) => dump(t, x)));

    // Files that must be refused, and a break halfway: nothing may change.
    const was = state(), S = f.settings, up = async (job, parts) => { let n = 0; for (const [table, rows] of parts) { const r = await d.api("POST", `/api/restore/${job}/${n++}`, { table, rows }); if (r.status !== 200) return r; } };
    const users = f.users.filter((u) => u.role !== "owner"), all = [["users", users], ["products", f.products], ["sales", f.sales], ["sale_items", f.sale_items], ["held_sales", f.held_sales], ["stock_moves", f.stock_moves], ["shifts", f.shifts], ["cash_moves", f.cash_moves], ["audit", f.audit]];
    const end = (job, parts) => d.api("POST", `/api/restore/${job}`, { parts, settings: S, made_at: 1 });
    assert.equal((await up(uid(), [["users", [{ ...f.users[0], role: "owner", id: uid() }]]])).error, "bad_file", "a file cannot bring in an owner");
    assert.equal((await up(uid(), [["products", [{ ...f.products[0], price: "1" }]]])).error, "bad_file"); assert.equal((await up(uid(), [["sessions", [{}]]])).status, 400);
    assert.equal((await up(uid(), [["product_photos", [{ ...f.product_photos[0], image: Buffer.from("<svg onload=alert(1)>").toString("hex").toUpperCase() }]]])).error, "bad_file");
    assert.equal((await up(uid(), [["held_sales", [{ ...f.held_sales[0], data: f.held_sales[1].data }]]])).error, "bad_file"); assert.equal((await up(uid(), [["held_sales", [{ ...f.held_sales[0], data: "{" }]]])).error, "bad_file");
    let job = uid(); await up(job, all.slice(0, 5)); assert.equal((await end(job, all.length)).error, "bad_file", "parts missing"); assert.equal(state(), was);
    job = uid(); await up(job, all.map(([k, r]) => [k, k === "sales" ? r.slice(1) : r])); assert.equal((await end(job, all.length)).error, "restore_sales"); assert.equal(state(), was, "a recorded sale is never dropped");
    job = uid(); await up(job, all.map(([k, r]) => [k, k === "sales" ? r.map((x) => ({ ...x, total: 1 })) : r])); assert.equal((await end(job, all.length)).error, "restore_sales"); assert.equal(state(), was, "or altered");
    job = uid(); await up(job, all.map(([k, r]) => [k, k === "products" ? r.map((x) => ({ ...x, barcode: "9" })) : r])); assert.equal((await end(job, all.length)).error, "bad_file"); assert.equal(state(), was, "clashing barcodes");
    job = uid(); await up(job, all.map(([k, r]) => [k, k === "products" ? r.slice(1) : r])); assert.equal((await end(job, all.length)).error, "bad_file"); assert.equal(state(), was, "history of a product that isn't there");
    await pick(d, "{}"); await d.waitForSelector(".toasts .bad"); assert.equal(await d.$("dialog .facts"), null);

    // The owner refuses the waiting sale after the backup was made. Restoring must not undo that.
    assert.equal((await d.api("POST", `/api/held/${held.id}/reject`)).status, 200);

    // Now for real, with one lost connection on the way and the last reply lost.
    let cut = 0; await d.route("**/api/restore/**", async (r) => { cut++; if (cut === 2) return r.abort(); if (/restore\/[^/]+$/.test(r.request().url()) && !d.lost) { d.lost = true; await r.fetch(); return r.abort(); } return r.continue(); });
    await pick(d, f); await d.waitForSelector("dialog .facts"); if (process.env.SHOT) await d.screenshot({ path: process.env.SHOT + "restore.png" });
    const safety = await download(d, () => d.click("dialog footer .danger")); assert.match(safety.name, /sebelum/); assert.ok(safety.data.products.some((p) => p.name === "Salah"));
    await d.waitForSelector("dialog", { state: "detached", timeout: 15000 }); assert.ok(d.lost); await d.unroute("**/api/restore/**");
    for (const x of DATA.filter((x) => !["audit", "users", "held_sales"].includes(x))) assert.deepEqual(dump(t, x), before[x], x);
    assert.deepEqual(t.sql("SELECT decision FROM held_sales"), [{ decision: "rejected" }, { decision: "rejected" }], "a decision stands");
    assert.equal(t.sql(`SELECT active FROM users WHERE id='${budi}'`)[0].active, 0, "a disabled cashier stays disabled");
    assert.equal(t.sql("SELECT COUNT(*) n FROM audit WHERE action='restore'")[0].n, 1, "once, even when sent twice"); assert.ok(t.sql("SELECT COUNT(*) n FROM audit")[0].n > log, "the log keeps what happened since"); assert.equal(t.sql("SELECT COUNT(*) n FROM restore_chunks")[0].n, 0);
    await d.click("[data-tab=sell]"); await d.waitForSelector(".tile >> text=Roti");
    assert.equal((await d.api("POST", "/api/sales", sale(roti, 6000))).sale.number.slice(-4), "0005");
    await open(d); await pick(d, f); await d.click("dialog footer .danger"); await d.waitForSelector(".toasts >> text=tidak ada di berkas"); assert.equal(t.sql("SELECT COUNT(*) n FROM sales")[0].n, 5);
    assert.deepEqual(d.errors, []);
  } finally { if (process.env.LOG) console.log(t.log()); await t.stop(); }

  // A new, empty shop, as after losing the database.
  t = await start(); try {
    const d = await shop(t, "Baru"), me = t.sql("SELECT id FROM users")[0].id, old = file.data.users.find((u) => u.role === "owner").id;
    t.google.g.script = (await d.api("POST", "/api/sheet/script")).script; assert.equal((await d.api("POST", "/api/sheet", { link: "https://script.google.com/macros/s/AKfycbTestTestTestTestTest_123/exec" })).status, 200);
    await open(d); await pick(d, file.data); await d.click("dialog footer .danger"); await d.waitForSelector("dialog", { state: "detached", timeout: 15000 });
    const mine = (rows) => rows.map((r) => ("user_id" in r && r.user_id === old ? { ...r, user_id: me } : r));
    for (const x of DATA.filter((x) => x !== "audit" && x !== "users")) assert.deepEqual(dump(t, x), mine(before[x]), x);
    assert.deepEqual(t.sql("SELECT id,role FROM users ORDER BY role"), [{ id: budi, role: "cashier" }, { id: me, role: "owner" }], "still one owner");
    const log = t.sql("SELECT * FROM audit ORDER BY id"); assert.deepEqual(log.slice(0, before.audit.length), before.audit); assert.deepEqual(log.slice(before.audit.length).map((r) => r.action), ["device.setup", "sheets.script", "sheets.connect", "backup", "restore"]);
    assert.equal(t.sql("SELECT value FROM settings WHERE key='cashier_discount'")[0].value, "7"); assert.equal(t.sql("SELECT COUNT(*) n FROM credentials")[0].n, 1);
    assert.equal((await fetch(`${URL_}/photo/${file.data.product_photos[0].key}`)).status, 200);
    const p = file.data.products.find((x) => x.name === "Roti").id; assert.equal((await d.api("POST", "/api/sales", sale(p, 6000))).sale.number.slice(-4), "0005", "receipt numbers carry on");
    const late = await d.api("POST", `/api/held/${held.id}/approve`); assert.equal(late.sale?.total, 2, JSON.stringify(late)); assert.equal(late.sale.user_name, "Budi"); assert.equal((await d.api("GET", "/api/held")).sales.length, 0);
    await until(() => t.google.rows(910001).filter(Boolean).length === 8 && t.google.rows(910003).filter(Boolean).length === 3, 15000, "the sheet is written again");
    assert.ok((await d.api("GET", "/api/shift")).shift, "the open drawer is back"); assert.ok((await d.api("POST", `/api/people/${budi}/device`)).link); assert.deepEqual(d.errors, []);
  } finally { await t.stop(); }
});
