import type { Product } from "../shared/types";
import { audit, bad, body, Fail, int, isConstraint, json, MONEY, notify, oneOf, settings, str, type C } from "./lib";
import { queueMoves, touchProducts } from "./sheets";

const COLS = "id,name,barcode,category,price,cost,stock,min_stock,track_stock,archived,photo,sold";

export async function list(c: C) {
  const { results } = await c.env.DB.prepare(`SELECT ${COLS} FROM products ORDER BY sold DESC, name COLLATE NOCASE`).all<Product>();
  // What the shop pays for goods is the owner's business.
  return json({ products: c.me.role === "owner" ? results : results.filter((p) => !p.archived).map(({ cost: _, ...p }) => p) });
}

function fields(b: Record<string, unknown>) {
  return {
    name: str(b.name, "name", 120, 1),
    barcode: str(b.barcode, "barcode", 64),
    category: str(b.category, "category", 60),
    price: int(b.price, "price", 0, MONEY),
    cost: int(b.cost ?? 0, "cost", 0, MONEY),
    min_stock: int(b.min_stock ?? 0, "min_stock", 0, 1e7),
    track_stock: b.track_stock === false || b.track_stock === 0 ? 0 : 1,
  };
}
const dup = (e: unknown) => (isConstraint(e, "products.barcode") ? new Fail(409, "barcode_taken") : e);

export async function create(c: C) {
  const b = await body(c.req), f = fields(b), now = Date.now(), ref = crypto.randomUUID();
  const stock = f.track_stock ? int(b.stock ?? 0, "stock", 0, 1e7) : 0;
  const s = await settings(c.env), db = c.env.DB;
  try {
    const r = await db.batch<{ id: number }>([
      db.prepare("INSERT INTO products(name,barcode,category,price,cost,stock,min_stock,track_stock,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?9) RETURNING id")
        .bind(f.name, f.barcode, f.category, f.price, f.cost, stock, f.min_stock, f.track_stock, now),
      db.prepare("INSERT INTO stock_moves(product_id,type,qty,balance,ref,user_name,created_at) SELECT last_insert_rowid(),'initial',?1,?1,?2,?3,?4 WHERE ?1<>0").bind(stock, ref, c.me.name, now),
      audit(c.env, c.me.name, "product.add", f.name),
      ...(s.sheet_id ? [db.prepare("INSERT OR REPLACE INTO sheet_products SELECT MAX(id),? FROM products").bind(ref), ...queueMoves(c.env, ref)] : []),
    ]);
    notify(c, [{ type: "products" }]);
    return json({ id: r[0].results[0].id });
  } catch (e) { throw dup(e); }
}

export async function update(c: C) {
  const id = int(Number(c.p.id), "id", 1, 1e12), b = await body(c.req), f = fields(b);
  const archived = b.archived === true || b.archived === 1 ? 1 : 0;
  const old = await c.env.DB.prepare(`SELECT ${COLS} FROM products WHERE id=?`).bind(id).first<Product>();
  if (!old) throw new Fail(404, "not_found");
  const s = await settings(c.env);
  const changed = (["name", "barcode", "category", "price", "cost", "min_stock", "track_stock"] as const)
    .filter((k) => old[k] !== f[k]).map((k) => `${k} ${old[k]} > ${f[k]}`);
  if (old.archived !== archived) changed.push(archived ? "archived" : "restored");
  try {
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO product_prices(product_id,price,until) SELECT id,price,? FROM products WHERE id=? AND price<>?").bind(Date.now(), id, f.price),
      c.env.DB.prepare("UPDATE products SET name=?,barcode=?,category=?,price=?,cost=?,min_stock=?,track_stock=?,archived=?,updated_at=? WHERE id=?")
        .bind(f.name, f.barcode, f.category, f.price, f.cost, f.min_stock, f.track_stock, archived, Date.now(), id),
      audit(c.env, c.me.name, "product.edit", `${old.name}: ${changed.join(", ") || "-"}`),
      ...(s.sheet_id ? [touchProducts(c.env, [id])] : []),
    ]);
  } catch (e) { throw dup(e); }
  notify(c, [{ type: "products" }]);
  return json({ ok: true });
}

/** Adds new products. A barcode that already exists updates name, category and prices, never its stock. */
export async function importRows(c: C) {
  const rows = (await body(c.req)).rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > 200) throw bad("rows");
  const list = rows.map((r) => {
    if (!r || typeof r !== "object") throw bad("rows");
    const f = fields(r as Record<string, unknown>);
    return { ...f, stock: f.track_stock ? int((r as { stock?: unknown }).stock ?? 0, "stock", 0, 1e7) : 0 };
  });
  const codes = list.map((r) => r.barcode).filter(Boolean);
  const twice = codes.find((x, i) => codes.indexOf(x) !== i);
  if (twice) throw new Fail(409, "barcode_twice", { value: twice });
  const db = c.env.DB, now = Date.now(), ref = crypto.randomUUID(), s = await settings(c.env);
  const { results } = await db.prepare("SELECT barcode FROM products WHERE archived=0 AND barcode IN (SELECT value FROM json_each(?))").bind(JSON.stringify(codes)).all<{ barcode: string }>();
  const known = new Set(results.map((r) => r.barcode));
  const fresh = list.filter((r) => !r.barcode || !known.has(r.barcode)), old = list.filter((r) => r.barcode && known.has(r.barcode));
  const maxId = (await db.prepare("SELECT COALESCE(MAX(id),0) AS n FROM products").first<{ n: number }>())!.n;
  try {
    await db.batch([
      db.prepare(`INSERT INTO products(name,barcode,category,price,cost,stock,min_stock,track_stock,created_at,updated_at)
        SELECT value->>'name',value->>'barcode',value->>'category',value->>'price',value->>'cost',value->>'stock',value->>'min_stock',value->>'track_stock',?1,?1 FROM json_each(?2)`).bind(now, JSON.stringify(fresh)),
      db.prepare("INSERT INTO stock_moves(product_id,type,qty,balance,ref,user_name,created_at) SELECT id,'initial',stock,stock,?1,?2,?3 FROM products WHERE id>?4 AND created_at=?3 AND stock<>0").bind(ref, c.me.name, now, maxId),
      db.prepare("INSERT INTO product_prices(product_id,price,until) SELECT p.id,p.price,?1 FROM products p JOIN json_each(?2) j ON p.barcode=j.value->>'barcode' WHERE p.archived=0 AND p.price<>j.value->>'price'").bind(now, JSON.stringify(old)),
      db.prepare(`UPDATE products SET name=j.name,category=j.category,price=j.price,cost=j.cost,min_stock=j.min_stock,updated_at=?1
        FROM (SELECT value->>'barcode' barcode,value->>'name' name,value->>'category' category,value->>'price' price,value->>'cost' cost,value->>'min_stock' min_stock FROM json_each(?2)) j
        WHERE products.barcode=j.barcode AND products.archived=0`).bind(now, JSON.stringify(old)),
      audit(c.env, c.me.name, "product.import", `${fresh.length} new, ${old.length} updated`),
      ...(s.sheet_id ? [db.prepare("INSERT OR REPLACE INTO sheet_products SELECT id,? FROM products WHERE updated_at=?").bind(ref, now), ...queueMoves(c.env, ref)] : []),
    ]);
  } catch (e) { throw dup(e); }
  notify(c, [{ type: "products" }]);
  return json({ added: fresh.length, updated: old.length });
}

/** receive: goods in. count: set to what was counted on the shelf. damaged: goods out. */
export async function stock(c: C) {
  const b = await body(c.req), id = int(b.product_id, "product_id", 1, 1e12);
  const type = oneOf(b.type, "type", ["receive", "count", "damaged"] as const);
  const qty = int(b.qty, "qty", type === "count" ? 0 : 1, 1e7), note = str(b.note, "note", 200);
  const cost = b.cost === undefined || b.cost === null ? null : int(b.cost, "cost", 0, MONEY);
  const db = c.env.DB, now = Date.now(), ref = crypto.randomUUID(), s = await settings(c.env);
  const p = await db.prepare("SELECT name,track_stock FROM products WHERE id=?").bind(id).first<{ name: string; track_stock: number }>();
  if (!p) throw new Fail(404, "not_found");
  if (!p.track_stock) throw new Fail(409, "not_tracked");
  // The move is written first, from the stock as it is inside the transaction, so a sale landing at the same moment is not lost.
  const delta = type === "count" ? "?1 - stock" : type === "receive" ? "?1" : "-?1";
  const r = await db.batch<{ stock: number }>([
    db.prepare(`INSERT INTO stock_moves(product_id,type,qty,balance,note,ref,user_name,created_at) SELECT id,?2,${delta},stock+(${delta}),?3,?4,?5,?6 FROM products WHERE id=?7`)
      .bind(qty, type, note, ref, c.me.name, now, id),
    db.prepare("UPDATE products SET stock=(SELECT balance FROM stock_moves WHERE ref=?1), cost=COALESCE(?2,cost), updated_at=?3 WHERE id=?4 RETURNING stock").bind(ref, type === "receive" ? cost : null, now, id),
    db.prepare("INSERT INTO tx_guard(ok) SELECT 0 FROM products WHERE id=? AND stock<0 AND ?='damaged'").bind(id, type),
    audit(c.env, c.me.name, `stock.${type}`, `${p.name}: ${qty}${note ? ` (${note})` : ""}`),
    ...(s.sheet_id ? [touchProducts(c.env, [id]), ...queueMoves(c.env, ref)] : []),
  ]).catch((e) => { throw isConstraint(e, "ok = 1") ? new Fail(409, "out_of_stock", { items: [{ id, name: p.name }] }) : e; });
  const now_ = r[1].results[0].stock;
  notify(c, [{ type: "stock", data: [[id, now_]] }]);
  return json({ stock: now_ });
}

export async function moves(c: C) {
  const pid = Number(c.url.searchParams.get("product") ?? 0), before = Number(c.url.searchParams.get("before") ?? 0) || 9e15;
  const { results } = await c.env.DB.prepare(
    `SELECT m.id,m.product_id,p.name AS product,m.type,m.qty,m.balance,m.note,m.user_name,m.created_at FROM stock_moves m JOIN products p ON p.id=m.product_id
     WHERE m.id<?1 ${pid ? "AND m.product_id=?2" : "AND ?2=0"} ORDER BY m.id DESC LIMIT 50`).bind(before, pid).all();
  return json({ moves: results });
}
