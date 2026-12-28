import { audit, bad, body, Fail, int, isConstraint, json, notify, oneOf, publicSettings, putSetting, settings, uuid, type C } from "./lib";
import { checkSettings } from "./office";
import { startRebuild } from "./sheets";

/**
 * What a backup holds. "t" is text, "i" a whole number, "b" a JPEG as hex, "j" a waiting offline sale as JSON, and "?" may be empty.
 * A new column in one of these tables must be added here too; a test compares this list with the database.
 *
 * Passkeys and recovery codes are left out on purpose. Without them, nobody can use a stolen or altered file to get in,
 * and restoring an old file can't let a removed device or a disabled cashier back in.
 */
const TABLES = {
  users: { id: "t", name: "t", role: "t", active: "i", created_at: "i" },
  products: { id: "i", name: "t", barcode: "t", category: "t", price: "i", cost: "i", stock: "i", min_stock: "i", track_stock: "i", archived: "i", created_at: "i", updated_at: "i", photo: "t?", sold: "i", ref: "t?" },
  sales: { id: "t", number: "t", user_id: "t", user_name: "t", shift_id: "t?", created_at: "i", recorded_at: "i", qty: "i", subtotal: "i", discount: "i", tax: "i", tax_rate: "i", tax_inclusive: "i", total: "i", payment: "t", tendered: "i", change_due: "i", note: "t", offline: "i", flags: "t", voided_at: "i?", voided_by: "t?", void_reason: "t?" },
  sale_items: { sale_id: "t", line: "i", product_id: "i", name: "t", barcode: "t", price: "i", cost: "i", qty: "i", total: "i" },
  held_sales: { id: "t", user_id: "t", user_name: "t", shift_id: "t?", created_at: "i", received_at: "i", total: "i", flags: "t", data: "j", decided_at: "i?", decided_by: "t?", decision: "t?" },
  stock_moves: { id: "i", product_id: "i", type: "t", qty: "i", balance: "i", note: "t", ref: "t", user_name: "t", created_at: "i" },
  shifts: { id: "t", user_id: "t", user_name: "t", opened_at: "i", opening_cash: "i", closed_at: "i?", counted_cash: "i?", expected_cash: "i?", note: "t" },
  cash_moves: { id: "t", shift_id: "t", amount: "i", note: "t", user_id: "t", created_at: "i" },
  audit: { id: "i", at: "i", user_name: "t", action: "t", detail: "t" },
  product_photos: { key: "t", product_id: "i", image: "b?", vec: "t?", created_at: "i" },
} as const satisfies Record<string, Record<string, string>>;
type Table = keyof typeof TABLES;
const NAMES = Object.keys(TABLES) as Table[];
const cols = (t: Table) => Object.keys(TABLES[t]);

// ---- making a backup ----
/** Changes whenever anything in a backup may have changed, so the app can tell that its pages belong together. */
const stamp = (c: C) => c.env.DB.prepare("SELECT (SELECT COALESCE(MAX(rowid),0) FROM sales)||'-'||(SELECT COALESCE(MAX(rowid),0) FROM held_sales)||'-'||(SELECT COALESCE(MAX(id),0) FROM stock_moves)||'-'||(SELECT COALESCE(MAX(id),0) FROM audit) s").first<{ s: string }>();
export async function begin(c: C) {
  await audit(c.env, c.me.name, "backup").run();
  return check(c);
}
export async function check(c: C) { return json({ stamp: (await stamp(c))!.s }); }

/** One page at a time, so a large shop still fits the free plan's limits. */
export async function page(c: C) {
  const after = Number(c.url.searchParams.get("after")) || 0, db = c.env.DB;
  if (c.p.table === "settings") return json({ rows: [publicSettings(await settings(c.env))], next: null });
  const table = NAMES.find((x) => x === c.p.table);
  if (!table) throw new Fail(404, "not_found");
  const list = cols(table).map((k) => (TABLES[table] as Record<string, string>)[k][0] === "b" ? `iif(${k} IS NULL,NULL,hex(${k})) ${k}` : k), size = table === "product_photos" ? 5 : table === "held_sales" ? 50 : 500;
  const { results } = await db.prepare(table === "sale_items"
    ? `SELECT s.rowid _n,${list.map((k) => `i.${k}`)} FROM (SELECT rowid,id FROM sales WHERE rowid>? ORDER BY rowid LIMIT 200) s JOIN sale_items i ON i.sale_id=s.id ORDER BY s.rowid,i.line`
    : `SELECT rowid _n,${list} FROM ${table} WHERE rowid>? ORDER BY rowid LIMIT ${size}`).bind(after).all<Record<string, unknown> & { _n: number }>();
  const next = results.length ? results[results.length - 1]._n : null;
  return json({ rows: results.map(({ _n, ...r }) => r), next });
}

// ---- restoring one ----
const printable = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " "); // could reach a receipt printer as commands
/** The sale inside a held_sales row, or null if it isn't one that belongs to that row. */
function heldData(text: string, id: unknown) {
  if (text.length > 200_000) return null;
  try {
    const d = JSON.parse(text, (_, v) => (typeof v === "string" ? printable(v) : v));
    return d.input.id === id && d.sale.id === id && Array.isArray(d.input.want) && Array.isArray(d.sale.items) ? JSON.stringify(d) : null;
  } catch { return null; }
}
function clean(table: Table, row: unknown): unknown[] {
  if (!row || typeof row !== "object") throw new Fail(400, "bad_file");
  const r = row as Record<string, unknown>, no = () => new Fail(400, "bad_file", { field: table });
  // A file can add cashiers but never an owner. The app sends other owners as cashiers, for an owner to promote.
  if (table === "users" && (r.role !== "cashier" || uuid(r.id, "id") !== r.id)) throw no();
  if (table === "product_photos" && !/^[\w-]{24}$/.test(String(r.key))) throw no();
  return Object.entries(TABLES[table]).map(([k, kind]) => {
    const v = r[k];
    if (v === null && kind.endsWith("?")) return null;
    if (kind[0] === "i") { if (!Number.isSafeInteger(v)) throw no(); return v; }
    if (typeof v !== "string") throw no();
    if (kind[0] === "b") { if (v.length > 120_000 || v.length % 2 || !/^FFD8FF[0-9A-F]+$/.test(v)) throw no(); return v; }
    if (kind[0] === "j") { const d = heldData(v, r.id); if (!d) throw no(); return d; }
    if (v.length > 2000) throw no();
    return printable(v);
  });
}
/** Takes one part of the file. Nothing in the shop changes yet, and sending a part twice is harmless. */
export async function part(c: C) {
  const job = uuid(c.p.job, "job"), n = int(Number(c.p.n), "n", 0, 100_000), b = await body(c.req, 1_900_000), db = c.env.DB;
  const table = oneOf(b.table, "table", NAMES);
  if (!Array.isArray(b.rows) || !b.rows.length || b.rows.length > 500) throw bad("rows");
  const data = JSON.stringify(b.rows.map((r) => clean(table, r)));
  await db.batch([
    ...(n === 0 ? [db.prepare("DELETE FROM restore_chunks WHERE job<>?").bind(job)] : []),
    db.prepare("INSERT OR REPLACE INTO restore_chunks(job,n,tbl,data,created_at) VALUES(?,?,?,?,?)").bind(job, n, table, data, Date.now()),
  ]);
  return json({ ok: true });
}

/** Puts the uploaded file in place, all of it or nothing. Sales that are already recorded are never changed or removed. */
export async function finish(c: C) {
  const job = uuid(c.p.job, "job"), b = await body(c.req), parts = int(b.parts, "parts", 0, 100_001), made = int(b.made_at, "made_at", 0, 1e14), next = checkSettings((b.settings ?? {}) as Record<string, unknown>);
  const db = c.env.DB, done = () => db.prepare("SELECT 1 x FROM meta WHERE key='restored' AND value=?").bind(job).first();
  if (await done()) return json({ ok: true }); // the reply to the first try was lost
  const s = await settings(c.env);
  const sql = (q: string) => db.prepare(q).bind(job);
  /** The uploaded rows of one table. Every statement that uses it binds the job as ?1. */
  const file = (t: Table, only?: string[]) => `SELECT ${cols(t).flatMap((k, i) => only && !only.includes(k) ? [] : [(TABLES[t] as Record<string, string>)[k][0] === "b" ? `unhex(j.value->>${i}) ${k}` : `j.value->>${i} ${k}`])} FROM restore_chunks c, json_each(c.data) j WHERE c.job=?1 AND c.tbl='${t}'`;
  const stop = (when: string) => sql(`INSERT INTO tx_guard(ok) SELECT 0 WHERE ${when}`);
  const drop = (t: Table, key: string) => sql(`DELETE FROM ${t} WHERE ${key} NOT IN (${file(t, [key])})`);
  // Only what differs is written, because the free plan counts written rows.
  const replace = (t: Table) => sql(`INSERT OR REPLACE INTO ${t}(${cols(t)}) SELECT * FROM (${file(t)}) EXCEPT SELECT ${cols(t)} FROM ${t}`);
  const lost = (t: "sales" | "sale_items") => `EXISTS(SELECT ${cols(t)} FROM ${t} EXCEPT SELECT * FROM (${file(t)}))`;
  const same = (t: Table) => `(SELECT COUNT(*) FROM ${t})<>(SELECT COUNT(*) FROM (${file(t, [cols(t)[0]])}))`;
  try {
    await db.batch([
      db.prepare("PRAGMA defer_foreign_keys = on"),
      db.prepare("INSERT INTO tx_guard(ok) SELECT 0 WHERE (SELECT COUNT(*) FROM restore_chunks WHERE job=?1)<>?2").bind(job, parts),
      stop(lost("sales")), stop(lost("sale_items")),
      // People who are already here keep their name, status and devices.
      sql(`INSERT OR IGNORE INTO users(${cols("users")}) SELECT * FROM (${file("users")})`),
      drop("product_photos", "key"), drop("stock_moves", "id"), drop("cash_moves", "id"), drop("shifts", "id"), drop("products", "id"),
      replace("products"), replace("shifts"), replace("cash_moves"), replace("stock_moves"),
      sql(`INSERT INTO sales(${cols("sales")}) SELECT * FROM (${file("sales")}) WHERE id NOT IN (SELECT id FROM sales)`),
      sql(`INSERT INTO sale_items(${cols("sale_items")}) SELECT * FROM (${file("sale_items")}) WHERE (sale_id,line) NOT IN (SELECT sale_id,line FROM sale_items)`),
      // Nothing here is ever removed. A decision the shop already made stands; one it is missing comes from the file.
      sql(`INSERT INTO held_sales(${cols("held_sales")}) SELECT * FROM (${file("held_sales")}) WHERE true ON CONFLICT(id) DO UPDATE
        SET decided_at=excluded.decided_at,decided_by=excluded.decided_by,decision=excluded.decision WHERE held_sales.decided_at IS NULL AND excluded.decided_at IS NOT NULL`),
      sql(`INSERT INTO product_photos(${cols("product_photos")}) SELECT * FROM (${file("product_photos")}) WHERE key NOT IN (SELECT key FROM product_photos)`),
      db.prepare("UPDATE products SET photo=(SELECT key FROM product_photos WHERE product_id=products.id AND image IS NOT NULL ORDER BY created_at LIMIT 1) WHERE photo IS NOT NULL AND photo NOT IN (SELECT key FROM product_photos)"),
      // REPLACE could have swallowed a row that shares a barcode or number with another one in the file.
      ...(["products", "shifts", "cash_moves", "stock_moves", "sales", "sale_items", "product_photos"] as const).map((t) => stop(same(t))),
      // The transaction would fail on these anyway, but without saying why.
      ...[["sale_items", "sale_id", "sales"], ["stock_moves", "product_id", "products"], ["product_photos", "product_id", "products"], ["cash_moves", "shift_id", "shifts"]].map(([t, key, of]) => db.prepare(`INSERT INTO tx_guard(ok) SELECT 0 WHERE EXISTS(SELECT 1 FROM ${t} WHERE ${key} NOT IN (SELECT id FROM ${of}))`)),
      // The log keeps what it has. If its numbers clash with older entries from another copy of the shop, it moves behind them.
      sql(`UPDATE audit SET id=id+(SELECT MAX(id) FROM audit)+(SELECT MAX(id) FROM (${file("audit", ["id"])}))
        WHERE id IN (SELECT id FROM (SELECT ${cols("audit")} FROM audit EXCEPT SELECT * FROM (${file("audit")})))
        AND EXISTS(SELECT 1 FROM (SELECT ${cols("audit")} FROM audit EXCEPT SELECT * FROM (${file("audit")})) WHERE id IN (${file("audit", ["id"])}))`),
      sql(`INSERT INTO audit(${cols("audit")}) SELECT * FROM (${file("audit")}) WHERE id NOT IN (SELECT id FROM audit)`),
      // The next receipt must not get a number that was already used.
      db.prepare("INSERT INTO counters(name,value) SELECT 'day:'||substr(number,1,6),MAX(CAST(substr(number,8) AS INTEGER)) FROM sales WHERE true GROUP BY 1 ON CONFLICT(name) DO UPDATE SET value=excluded.value WHERE excluded.value>value"),
      ...Object.entries(next).map(([k, v]) => putSetting(c.env, k, v)),
      ...(s.sheet_id ? startRebuild(c.env, s.sheet_id) : []),
      sql("INSERT INTO meta(key,value) VALUES('restored',?1) ON CONFLICT(key) DO UPDATE SET value=?1"),
      db.prepare("DELETE FROM restore_chunks"),
      audit(c.env, c.me.name, "restore", new Date(made).toISOString()),
    ]);
  } catch (e) {
    if (await done()) return json({ ok: true });
    if (isConstraint(e, "ok = 1") && await sql(`SELECT 1 x WHERE ${lost("sales")} OR ${lost("sale_items")}`).first()) throw new Fail(409, "restore_sales");
    if (/constraint/i.test(String(e))) { console.error(JSON.stringify({ msg: "restore refused", error: String(e) })); throw new Fail(400, "bad_file"); }
    throw e;
  }
  notify(c, [{ type: "settings" }, { type: "products" }, { type: "vision" }, { type: "sale", to: "owner" }]);
  return json({ ok: true });
}
