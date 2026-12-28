import { totals } from "../shared/money";
import type { Payment, Product, Sale, SaleItem } from "../shared/types";
import { asSettings, audit, bad, body, Fail, int, isConstraint, json, MONEY, notify, oneOf, readSettings, settings, str, uuid, type C, type SettingRow } from "./lib";
import { queueMoves, queueSale, touchProducts } from "./sheets";

const DAY = 86400_000;
const SALE = `id,number,user_name,created_at,qty,subtotal,discount,tax,tax_rate,tax_inclusive,total,payment,tendered,change_due,note,offline,flags,voided_at,voided_by,void_reason`;

const readSale = (c: C, id: string) => [
  c.env.DB.prepare(`SELECT user_id,${SALE} FROM sales WHERE id=?`).bind(id),
  c.env.DB.prepare("SELECT line,product_id,name,barcode,price,cost,qty,total FROM sale_items WHERE sale_id=? ORDER BY line").bind(id),
];
const withItems = async (c: C, id: string) => { const [s, i] = await c.env.DB.batch(readSale(c, id)); return assemble(c, s, i); };
function assemble(c: C, s: D1Result, i: D1Result): (Sale & { user_id: string }) | null {
  const sale = s.results[0] as (Sale & { user_id: string }) | undefined;
  if (!sale) return null;
  const items = i.results as unknown as SaleItem[];
  return { ...sale, items: c.me.role === "owner" ? items : items.map(({ cost: _, ...x }) => x) };
}
const out = (s: Sale & { user_id: string }) => { const { user_id: _, ...r } = s; return json({ sale: r }); };

export async function create(c: C) {
  const b = await body(c.req), id = uuid(b.id, "id"), now = Date.now();
  const offline = b.offline === true;
  const at = offline ? int(b.created_at, "created_at", now - 60 * DAY, now + 5 * 60_000) : now;
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 200) throw bad("items");
  const want = b.items.map((x) => {
    const r = (x ?? {}) as Record<string, unknown>;
    return { id: int(r.id, "items", 1, 1e12), qty: int(r.qty, "qty", 1, 100_000), price: int(r.price, "price", 0, MONEY) };
  });
  if (new Set(want.map((w) => w.id)).size !== want.length) throw bad("items");
  const d = (b.discount ?? {}) as Record<string, unknown>;
  const type = oneOf(d.type ?? "amount", "discount", ["amount", "percent"] as const);
  const discount = { type, value: int(d.value ?? 0, "discount", 0, type === "percent" ? 100 : MONEY) };
  const payment = oneOf<Payment>(b.payment, "payment", ["cash", "qris", "transfer"]);
  const note = str(b.note, "note", 200);
  const expected = int(b.expected, "expected", 0, MONEY * 10);

  const db = c.env.DB;
  // One trip to the database to read and one to write, so checkout stays quick on a slow line.
  const [set, prods, shifts, s0, i0] = await db.batch([
    readSettings(c.env),
    db.prepare("SELECT id,name,barcode,price,cost,track_stock,archived FROM products WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(want.map((w) => w.id))),
    db.prepare("SELECT id FROM shifts WHERE user_id=? AND closed_at IS NULL").bind(c.me.id),
    ...readSale(c, id),
  ]);
  // A retry after a dropped connection sends the same id and must get the same sale back.
  const before = assemble(c, s0, i0);
  if (before) { if (before.user_id !== c.me.id) throw new Fail(409, "conflict"); return out(before); }
  const s = asSettings(set.results as SettingRow[]), shift = shifts.results[0] as { id: string } | undefined;
  const byId = new Map((prods.results as unknown as Product[]).map((p) => [p.id, p]));
  const flags: string[] = [];
  const lines = want.map((w, i) => {
    const p = byId.get(w.id);
    if (!p) throw new Fail(409, "product_gone");
    if (p.archived && !offline) throw new Fail(409, "product_gone", { items: [{ id: p.id, name: p.name }] });
    if (p.price !== w.price) {
      // Online, the shop's current price always wins. Offline, the customer already paid, so record it and flag it for the owner.
      if (!offline) throw new Fail(409, "price_changed");
      if (!flags.includes("price")) flags.push("price");
    }
    return { line: i + 1, product_id: p.id, name: p.name, barcode: p.barcode, price: w.price, cost: p.cost ?? 0, qty: w.qty, total: w.price * w.qty, track: p.track_stock };
  });
  const t = totals(lines, discount, { rate: s.tax_rate, inclusive: s.tax_inclusive });
  if (t.subtotal > MONEY) throw bad("items");
  if (c.me.role !== "owner" && t.discount > Math.round((t.subtotal * s.cashier_discount) / 100)) {
    if (!offline) throw new Fail(403, "discount_limit", { max: s.cashier_discount });
    flags.push("discount");
  }
  if (t.total !== expected) {
    if (!offline) throw new Fail(409, "price_changed");
    flags.push("total");
  }
  let tendered = payment === "cash" ? int(b.tendered, "tendered", 0, MONEY * 10) : t.total;
  if (tendered < t.total) {
    if (!offline) throw bad("tendered");
    flags.push("short");
  }
  const change = Math.max(0, tendered - t.total);
  const qty = lines.reduce((n, l) => n + l.qty, 0);
  const local = new Date(at + s.tz * 3600_000).toISOString();
  const day = local.slice(2, 10).replace(/-/g, "");
  const items = JSON.stringify(lines);
  const tracked = JSON.stringify(lines.filter((l) => l.track).map((l) => ({ id: l.product_id, qty: l.qty })));
  const ids = lines.map((l) => l.product_id);

  let done: D1Result[];
  try {
    done = await db.batch([
      db.prepare("INSERT INTO counters(name,value) VALUES(?,1) ON CONFLICT(name) DO UPDATE SET value=value+1").bind(`day:${day}`),
      db.prepare(`INSERT INTO sales(id,number,user_id,user_name,shift_id,created_at,recorded_at,qty,subtotal,discount,tax,tax_rate,tax_inclusive,total,payment,tendered,change_due,note,offline,flags)
        SELECT ?1, ?2||'-'||printf('%04d',value), ?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20 FROM counters WHERE name='day:'||?2`)
        .bind(id, day, c.me.id, c.me.name, shift?.id ?? null, at, now, qty, t.subtotal, t.discount, t.tax, s.tax_rate, s.tax_inclusive ? 1 : 0, t.total, payment, tendered, change, note, offline ? 1 : 0, flags.join(",")),
      db.prepare(`INSERT INTO sale_items(sale_id,line,product_id,name,barcode,price,cost,qty,total)
        SELECT ?1,value->>'line',value->>'product_id',value->>'name',value->>'barcode',value->>'price',value->>'cost',value->>'qty',value->>'total' FROM json_each(?2)`).bind(id, items),
      db.prepare("UPDATE products SET sold=sold+j.qty, stock=stock-j.qty*j.track FROM (SELECT value->>'product_id' id,value->>'qty' qty,value->>'track' track FROM json_each(?)) j WHERE products.id=j.id").bind(items),
      ...(s.allow_negative || offline ? [] : [
        db.prepare("INSERT INTO tx_guard(ok) SELECT 0 FROM products WHERE stock<0 AND id IN (SELECT value->>'id' FROM json_each(?)) LIMIT 1").bind(tracked),
      ]),
      ...(offline ? [
        db.prepare("UPDATE sales SET flags=CASE WHEN flags='' THEN 'stock' ELSE flags||',stock' END WHERE id=?1 AND EXISTS(SELECT 1 FROM products WHERE stock<0 AND id IN (SELECT value->>'id' FROM json_each(?2)))").bind(id, tracked),
      ] : []),
      db.prepare(`INSERT INTO stock_moves(product_id,type,qty,balance,note,ref,user_name,created_at)
        SELECT p.id,'sale',-(j.value->>'qty'),p.stock,(SELECT number FROM sales WHERE id=?1),?1,?2,?3 FROM json_each(?4) j JOIN products p ON p.id=j.value->>'id'`).bind(id, c.me.name, now, tracked),
      ...(s.sheet_id ? [...queueSale(c.env, id, "sale"), ...queueMoves(c.env, id), touchProducts(c.env, ids)] : []),
      ...readSale(c, id), readStock(c, ids),
    ]);
  } catch (e) {
    if (isConstraint(e, "ok = 1")) {
      const short = await db.prepare("SELECT p.id,p.name,p.stock FROM products p JOIN json_each(?) j ON p.id=j.value->>'id' WHERE p.stock<j.value->>'qty'").bind(tracked).all();
      throw new Fail(409, "out_of_stock", { items: short.results });
    }
    if (isConstraint(e, "sales.id")) { const again = await withItems(c, id); if (again?.user_id === c.me.id) return out(again); }
    throw e;
  }
  const [s1, i1, stock] = done.slice(-3);
  announce(c, stock);
  return out(assemble(c, s1, i1)!);
}

const readStock = (c: C, ids: number[]) => c.env.DB.prepare("SELECT id,stock FROM products WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids));
const announce = (c: C, stock: D1Result) =>
  notify(c, [{ type: "stock", data: (stock.results as { id: number; stock: number }[]).map((r) => [r.id, r.stock]) }, { type: "sale", to: "owner" }]);

export async function list(c: C) {
  const q = c.url.searchParams, num = (k: string, or: number) => Number(q.get(k)) || or;
  const { results } = await c.env.DB.prepare(
    `SELECT ${SALE} FROM sales WHERE created_at>=?1 AND created_at<?2 ${c.me.role === "owner" ? "AND ?3<>''" : "AND user_id=?3"}
     AND (?4='' OR number LIKE '%'||?4||'%') ORDER BY created_at DESC LIMIT 50`,
  ).bind(num("from", 0), Math.min(num("to", 9e15), num("before", 9e15)), c.me.id, str(q.get("q"), "q", 20)).all<Sale>();
  return json({ sales: results });
}
export async function get(c: C) {
  const s = await withItems(c, uuid(c.p.id, "id"));
  if (!s || (c.me.role !== "owner" && s.user_id !== c.me.id)) throw new Fail(404, "not_found");
  return out(s);
}

/** Cancels a sale: the original stays on record, stock goes back, and the sheet gets a negative row. */
export async function cancel(c: C) {
  const id = uuid(c.p.id, "id"), reason = str((await body(c.req)).reason, "reason", 200, 3), now = Date.now(), db = c.env.DB;
  const sale = await withItems(c, id);
  if (!sale) throw new Fail(404, "not_found");
  if (sale.voided_at) throw new Fail(409, "already_void");
  const s = await settings(c.env), ref = `void:${id}`;
  try {
    await db.batch([
      db.prepare("UPDATE sales SET voided_at=?,voided_by=?,void_reason=? WHERE id=? AND voided_at IS NULL").bind(now, c.me.name, reason, id),
      db.prepare("INSERT INTO tx_guard(ok) SELECT 0 WHERE changes()<>1"),
      // Put back exactly what the sale took out, which also covers products whose tracking changed since.
      db.prepare("UPDATE products SET stock=stock-m.qty FROM (SELECT product_id,qty FROM stock_moves WHERE ref=?) m WHERE products.id=m.product_id").bind(id),
      db.prepare("UPDATE products SET sold=MAX(0,sold-i.qty) FROM (SELECT product_id,qty FROM sale_items WHERE sale_id=?) i WHERE products.id=i.product_id").bind(id),
      db.prepare("INSERT INTO stock_moves(product_id,type,qty,balance,note,ref,user_name,created_at) SELECT m.product_id,'void',-m.qty,p.stock,?1,?2,?3,?4 FROM stock_moves m JOIN products p ON p.id=m.product_id WHERE m.ref=?5")
        .bind(sale.number, ref, c.me.name, now, id),
      audit(c.env, c.me.name, "sale.void", `${sale.number}: ${sale.total}, ${reason}`),
      ...(s.sheet_id ? [...queueSale(c.env, id, "void"), ...queueMoves(c.env, ref), touchProducts(c.env, sale.items!.map((i) => i.product_id))] : []),
    ]);
  } catch (e) { throw isConstraint(e, "ok = 1") ? new Fail(409, "already_void") : e; }
  announce(c, await readStock(c, sale.items!.map((i) => i.product_id)).all());
  return out((await withItems(c, id))!);
}
