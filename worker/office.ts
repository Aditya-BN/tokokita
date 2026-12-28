import type { Shift } from "../shared/types";
import { audit, bad, body, Fail, hub, int, json, MONEY, notify, publicSettings, putSetting, settings, str, type C } from "./lib";
import { appsScript, connectSheet, startRebuild } from "./sheets";

// ---- cash drawer ----
const openShift = (c: C) =>
  c.env.DB.prepare(`SELECT s.*, (SELECT COALESCE(SUM(total),0) FROM sales WHERE shift_id=s.id AND payment='cash' AND voided_at IS NULL) AS cash_sales,
    (SELECT COALESCE(SUM(amount),0) FROM cash_moves WHERE shift_id=s.id) AS cash_moves FROM shifts s WHERE s.user_id=? AND s.closed_at IS NULL`).bind(c.me.id).first<Shift>();

export async function shift(c: C) {
  const s = await openShift(c);
  // A cashier counts the drawer before learning what should be in it.
  if (s && c.me.role !== "owner") { delete s.cash_sales; delete s.cash_moves; }
  return json({ shift: s });
}
export async function shiftOpen(c: C) {
  const cash = int((await body(c.req)).opening_cash, "opening_cash", 0, MONEY);
  try {
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO shifts(id,user_id,user_name,opened_at,opening_cash) VALUES(?,?,?,?,?)").bind(crypto.randomUUID(), c.me.id, c.me.name, Date.now(), cash),
      audit(c.env, c.me.name, "shift.open", String(cash)),
    ]);
  } catch (e) { throw String(e).includes("constraint") ? new Fail(409, "shift_open") : e; }
  return shift(c);
}
export async function cashMove(c: C) {
  const b = await body(c.req), amount = int(b.amount, "amount", -MONEY, MONEY), note = str(b.note, "note", 200, 2);
  if (!amount) throw bad("amount");
  const s = await openShift(c);
  if (!s) throw new Fail(409, "no_shift");
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO cash_moves(id,shift_id,amount,note,user_id,created_at) VALUES(?,?,?,?,?,?)").bind(crypto.randomUUID(), s.id, amount, note, c.me.id, Date.now()),
    audit(c.env, c.me.name, "cash.move", `${amount}: ${note}`),
  ]);
  return shift(c);
}
export async function shiftClose(c: C) {
  const b = await body(c.req), counted = int(b.counted_cash, "counted_cash", 0, MONEY), note = str(b.note, "note", 200);
  const s = await openShift(c);
  if (!s) throw new Fail(409, "no_shift");
  const r = await c.env.DB.batch<Shift>([
    c.env.DB.prepare(`UPDATE shifts SET closed_at=?1,counted_cash=?2,note=?3,expected_cash=opening_cash
      +(SELECT COALESCE(SUM(total),0) FROM sales WHERE shift_id=?4 AND payment='cash' AND voided_at IS NULL)
      +(SELECT COALESCE(SUM(amount),0) FROM cash_moves WHERE shift_id=?4) WHERE id=?4 AND closed_at IS NULL RETURNING *`).bind(Date.now(), counted, note, s.id),
    audit(c.env, c.me.name, "shift.close", String(counted)),
  ]);
  if (!r[0].results[0]) throw new Fail(409, "no_shift");
  notify(c, [{ type: "sale", to: "owner" }]);
  return json({ shift: r[0].results[0] });
}

// ---- reports ----
export async function report(c: C) {
  const q = c.url.searchParams, from = Number(q.get("from")), to = Number(q.get("to"));
  if (!(from >= 0 && to > from && to - from <= 400 * 86400_000)) throw bad("range");
  const s = await settings(c.env), off = s.tz * 3600_000, hourly = to - from <= 86400_000;
  const where = "created_at>=?1 AND created_at<?2 AND voided_at IS NULL", db = c.env.DB;
  const bucket = hourly ? `((created_at+${off})/3600000)%24` : `(created_at+${off})/86400000`;
  const [sum, cost, pay, by, top, staff, voids, shifts, stock] = await db.batch<Record<string, number & string>>([
    db.prepare(`SELECT COUNT(*) n,COALESCE(SUM(total),0) total,COALESCE(SUM(tax),0) tax,COALESCE(SUM(discount),0) discount,COALESCE(SUM(qty),0) qty,COALESCE(SUM(flags<>''),0) flagged FROM sales WHERE ${where}`).bind(from, to),
    db.prepare(`SELECT COALESCE(SUM(i.cost*i.qty),0) cost FROM sales s JOIN sale_items i ON i.sale_id=s.id WHERE s.${where.replaceAll("AND ", "AND s.")}`).bind(from, to),
    db.prepare(`SELECT payment k,COUNT(*) n,SUM(total) total FROM sales WHERE ${where} GROUP BY 1`).bind(from, to),
    db.prepare(`SELECT ${bucket} k,COUNT(*) n,SUM(total) total FROM sales WHERE ${where} GROUP BY 1 ORDER BY 1`).bind(from, to),
    db.prepare(`SELECT i.product_id id,i.name,SUM(i.qty) qty,SUM(i.total) total FROM sales s JOIN sale_items i ON i.sale_id=s.id WHERE s.${where.replaceAll("AND ", "AND s.")} GROUP BY i.product_id ORDER BY total DESC LIMIT 10`).bind(from, to),
    db.prepare(`SELECT user_name k,COUNT(*) n,SUM(total) total FROM sales WHERE ${where} GROUP BY user_id ORDER BY total DESC`).bind(from, to),
    db.prepare("SELECT COUNT(*) n,COALESCE(SUM(total),0) total FROM sales WHERE created_at>=? AND created_at<? AND voided_at IS NOT NULL").bind(from, to),
    db.prepare("SELECT * FROM shifts WHERE opened_at>=? AND opened_at<? ORDER BY opened_at DESC LIMIT 60").bind(from, to),
    db.prepare("SELECT COALESCE(SUM(MAX(stock,0)*cost),0) value,COALESCE(SUM(track_stock=1 AND stock<=min_stock),0) low FROM products WHERE archived=0"),
  ]);
  const t = sum.results[0], hpp = cost.results[0].cost;
  return json({
    hourly, sum: { ...t, cost: hpp, profit: t.total - t.tax - hpp }, payments: pay.results, buckets: by.results,
    top: top.results, staff: staff.results, voids: voids.results[0], shifts: shifts.results, stock: stock.results[0],
  });
}

// ---- settings, log, backup ----
export async function saveSettings(c: C) {
  const b = await body(c.req);
  const next = {
    store_name: str(b.store_name, "store_name", 60, 1), store_address: str(b.store_address, "store_address", 160),
    store_phone: str(b.store_phone, "store_phone", 40), receipt_footer: str(b.receipt_footer, "receipt_footer", 160),
    lang: b.lang === "en" ? "en" : "id", tz: int(b.tz, "tz", 7, 9), tax_rate: int(b.tax_rate, "tax_rate", 0, 5000),
    tax_inclusive: b.tax_inclusive === true, allow_negative: b.allow_negative === true,
    cashier_discount: int(b.cashier_discount, "cashier_discount", 0, 100), lock_minutes: int(b.lock_minutes, "lock_minutes", 1, 30),
  };
  const old = publicSettings(await settings(c.env)) as Record<string, unknown>;
  const diff = Object.entries(next).filter(([k, v]) => old[k] !== v);
  if (diff.length) await c.env.DB.batch([
    ...diff.map(([k, v]) => putSetting(c.env, k, v)),
    audit(c.env, c.me.name, "settings", diff.map(([k, v]) => `${k}=${v}`).join(", ")),
  ]);
  notify(c, [{ type: "settings" }]);
  return json({ settings: next });
}
export async function me(c: C) {
  const s = await settings(c.env);
  return json({ user: c.me, settings: publicSettings(s), sheets: !!s.sheet_id });
}
export async function auditLog(c: C) {
  const before = Number(c.url.searchParams.get("before")) || 9e15;
  return json({ entries: (await c.env.DB.prepare("SELECT id,at,user_name,action,detail FROM audit WHERE id<? ORDER BY id DESC LIMIT 60").bind(before).all()).results });
}
/** One page at a time, so a large shop still fits the free plan's limits. */
export async function backup(c: C) {
  const after = Number(c.url.searchParams.get("after")) || 0, db = c.env.DB;
  const page = async (sql: string) => (await db.prepare(sql).bind(after).all<Record<string, unknown> & { _n: number }>()).results;
  const table = c.p.table;
  if (after === 0 && table === "products") await audit(c.env, c.me.name, "backup").run();
  let rows;
  if (table === "products") rows = await page("SELECT id _n,* FROM products WHERE id>? ORDER BY id LIMIT 500");
  else if (table === "sales") rows = await page("SELECT rowid _n,* FROM sales WHERE rowid>? ORDER BY rowid LIMIT 500");
  else if (table === "sale_items") rows = await page("SELECT s.rowid _n,i.* FROM (SELECT rowid,id FROM sales WHERE rowid>? ORDER BY rowid LIMIT 200) s JOIN sale_items i ON i.sale_id=s.id ORDER BY s.rowid");
  else if (table === "stock_moves") rows = await page("SELECT id _n,* FROM stock_moves WHERE id>? ORDER BY id LIMIT 500");
  else if (table === "shifts") rows = await page("SELECT rowid _n,* FROM shifts WHERE rowid>? ORDER BY rowid LIMIT 500");
  else if (table === "cash_moves") rows = await page("SELECT rowid _n,* FROM cash_moves WHERE rowid>? ORDER BY rowid LIMIT 500");
  else throw new Fail(404, "not_found");
  const next = rows.length ? rows[rows.length - 1]._n : null;
  return json({ rows: rows.map(({ _n, ...r }) => r), next });
}

// ---- Google Sheets ----
export async function sheetStatus(c: C) {
  const s = await settings(c.env);
  const q = await c.env.DB.prepare("SELECT (SELECT COUNT(*) FROM outbox)+(SELECT COUNT(*) FROM sheet_products) n").first<{ n: number }>();
  return json({ id: s.sheet_id, title: s.sheet_title, error: s.sheet_error, synced_at: s.sheet_synced_at, waiting: s.sheet_id ? q!.n : 0 });
}
export async function sheetScript(c: C) {
  await audit(c.env, c.me.name, "sheets.script").run();
  return json({ script: await appsScript(c.env) });
}
export async function sheetConnect(c: C) {
  const title = await connectSheet(c.env, str((await body(c.req)).link, "link", 400, 20));
  await audit(c.env, c.me.name, "sheets.connect", title).run();
  await hub(c.env).wake(true);
  return sheetStatus(c);
}
export async function sheetRebuild(c: C) {
  const s = await settings(c.env);
  if (!s.sheet_id) throw new Fail(409, "no_sheet");
  await c.env.DB.batch([...startRebuild(c.env, s.sheet_id), audit(c.env, c.me.name, "sheets.rebuild")]);
  await hub(c.env).wake(true);
  return sheetStatus(c);
}
export async function sheetDisconnect(c: C) {
  await c.env.DB.batch([
    ...["sheet_id", "script_url", "sheet_title", "sheet_error"].map((k) => putSetting(c.env, k, "")),
    c.env.DB.prepare("DELETE FROM outbox"), c.env.DB.prepare("DELETE FROM sheet_products"),
    audit(c.env, c.me.name, "sheets.disconnect"),
  ]);
  return sheetStatus(c);
}

