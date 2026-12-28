import { derive, Fail, hmac, putSetting, settings, type Env } from "./lib";

/**
 * One-way live copy into Google Sheets. D1 stays the source of truth.
 *
 * Every queued entry is given its row number in the same transaction as the sale it describes, and each send
 * is a single atomic batchUpdate. Repeating a send after a timeout therefore rewrites the same rows.
 */
const TABS = {
  sales: { gid: 910001, id: "Penjualan", en: "Sales" },
  items: { gid: 910002, id: "Barang Terjual", en: "Items Sold" },
  stock: { gid: 910003, id: "Stok", en: "Stock" },
  moves: { gid: 910004, id: "Riwayat Stok", en: "Stock History" },
} as const;
type Tab = keyof typeof TABS;
type Col = [id: string, en: string, kind: "t" | "n" | "d", width: number];
const COLS: Record<Tab, Col[]> = {
  sales: [["Waktu", "Time", "d", 140], ["No. nota", "Receipt no.", "t", 110], ["Jenis", "Type", "t", 80], ["Kasir", "Cashier", "t", 110], ["Jumlah barang", "Items", "n", 100],
    ["Subtotal", "Subtotal", "n", 100], ["Diskon", "Discount", "n", 90], ["Pajak", "Tax", "n", 90], ["Total", "Total", "n", 110], ["Pembayaran", "Payment", "t", 100],
    ["Uang diterima", "Cash received", "n", 110], ["Kembalian", "Change", "n", 100], ["Catatan", "Note", "t", 220]],
  items: [["Waktu", "Time", "d", 140], ["No. nota", "Receipt no.", "t", 110], ["Jenis", "Type", "t", 80], ["Barang", "Product", "t", 220], ["Barcode", "Barcode", "t", 130],
    ["Jumlah", "Qty", "n", 80], ["Harga", "Price", "n", 100], ["Total", "Total", "n", 110], ["Modal", "Cost", "n", 100]],
  stock: [["Barang", "Product", "t", 220], ["Barcode", "Barcode", "t", 130], ["Kategori", "Category", "t", 120], ["Harga jual", "Price", "n", 100], ["Harga modal", "Cost", "n", 100],
    ["Stok", "Stock", "n", 80], ["Batas minimum", "Low-stock level", "n", 120], ["Nilai stok", "Stock value", "n", 110], ["Status", "Status", "t", 100], ["Diperbarui", "Updated", "d", 140]],
  moves: [["Waktu", "Time", "d", 140], ["Barang", "Product", "t", 220], ["Jenis", "Type", "t", 120], ["Perubahan", "Change", "n", 100], ["Sisa stok", "Balance", "n", 100], ["Oleh", "By", "t", 110], ["Catatan", "Note", "t", 220]],
};
const WORDS = {
  id: { sale: "Penjualan", void: "Dibatalkan", cash: "Tunai", qris: "QRIS", transfer: "Transfer", initial: "Stok awal", receive: "Barang masuk", count: "Hitung ulang", damaged: "Rusak/hilang", ok: "Aman", low: "Menipis", out: "Habis", archived: "Diarsipkan", untracked: "Tidak dihitung", flagged: "Perlu dicek" },
  en: { sale: "Sale", void: "Void", cash: "Cash", qris: "QRIS", transfer: "Transfer", initial: "Opening stock", receive: "Goods in", count: "Recount", damaged: "Damaged/lost", ok: "OK", low: "Low", out: "Out", archived: "Archived", untracked: "Not tracked", flagged: "Needs a look" },
};
export type Lang = "id" | "en";

// ---- queueing, always inside the caller's transaction ----
export const touchProducts = (env: Env, ids: number[]) =>
  env.DB.prepare("INSERT OR REPLACE INTO sheet_products(product_id,seq) SELECT value,? FROM json_each(?)").bind(crypto.randomUUID(), JSON.stringify([...new Set(ids)]));
const bump = (env: Env, tab: Tab, countSql: string, ...args: unknown[]) =>
  env.DB.prepare(`UPDATE counters SET value=value+(${countSql}) WHERE name='sheet:${tab}'`).bind(...args);
const at = (tab: Tab) => `(SELECT value FROM counters WHERE name='sheet:${tab}')`;
export const queueMoves = (env: Env, ref: string) => [
  env.DB.prepare(`INSERT INTO outbox(tab,ref,row) SELECT 'moves',id,${at("moves")}+ROW_NUMBER() OVER (ORDER BY id) FROM stock_moves WHERE ref=?`).bind(ref),
  bump(env, "moves", "SELECT COUNT(*) FROM stock_moves WHERE ref=?", ref),
];
export const queueSale = (env: Env, id: string, kind: "sale" | "void") => [
  env.DB.prepare(`INSERT INTO outbox(tab,kind,ref,row) SELECT 'sales',?,?,${at("sales")}+1`).bind(kind, id),
  bump(env, "sales", "1"),
  env.DB.prepare(`INSERT INTO outbox(tab,kind,ref,line,row) SELECT 'items',?1,sale_id,line,${at("items")}+ROW_NUMBER() OVER (ORDER BY line) FROM sale_items WHERE sale_id=?2`).bind(kind, id),
  bump(env, "items", "SELECT COUNT(*) FROM sale_items WHERE sale_id=?", id),
];

/** Queue everything from scratch. Row 1 is the header, so counters start at 1. */
export function startRebuild(env: Env, sheetId: string) {
  const all = "(SELECT id,'sale' kind,created_at t,0 o FROM sales UNION ALL SELECT id,'void',voided_at,1 FROM sales WHERE voided_at IS NOT NULL)";
  const sql = (s: string) => env.DB.prepare(s);
  return [
    putSetting(env, "sheet_id", sheetId), putSetting(env, "sheet_clear", true), putSetting(env, "sheet_error", ""),
    sql("DELETE FROM outbox"), sql("DELETE FROM sheet_products"),
    sql(`INSERT INTO outbox(tab,kind,ref,row) SELECT 'sales',kind,id,1+ROW_NUMBER() OVER (ORDER BY t,o,id) FROM ${all}`),
    sql(`INSERT INTO outbox(tab,kind,ref,line,row) SELECT 'items',a.kind,a.id,i.line,1+ROW_NUMBER() OVER (ORDER BY a.t,a.o,a.id,i.line) FROM ${all} a JOIN sale_items i ON i.sale_id=a.id`),
    sql("INSERT INTO outbox(tab,ref,row) SELECT 'moves',id,1+ROW_NUMBER() OVER (ORDER BY id) FROM stock_moves"),
    sql("INSERT INTO sheet_products SELECT id,'rebuild' FROM products"),
    sql(`INSERT OR REPLACE INTO counters(name,value) SELECT 'sheet:'||t.value,1+(SELECT COUNT(*) FROM outbox WHERE tab=t.value) FROM json_each('["sales","items","moves"]') t`),
  ];
}

// ---- Google, through a small Apps Script that lives in the owner's own spreadsheet ----
const SCRIPT_KEY = "apps-script-v1";
/** The script the owner pastes in. It does nothing unless the request is signed with the key inside it and under 5 minutes old. */
export const appsScript = async (env: Env) => `// Nota Kasir: menyalin penjualan dan stok ke spreadsheet ini.
// Jangan bagikan isi berkas ini. KEY di bawah berfungsi seperti kata sandi.
const KEY = '${await derive(env, SCRIPT_KEY)}';

function doPost(e) {
  try {
    const { body, sign } = JSON.parse(e.postData.contents);
    const mine = Utilities.base64Encode(Utilities.computeHmacSha256Signature(body, KEY, Utilities.Charset.UTF_8));
    if (sign !== mine) return reply({ error: 'key' });
    const { at, requests } = JSON.parse(body);
    if (Math.abs(Date.now() - at) > 300000) return reply({ error: 'late' });
    if (typeof Sheets === 'undefined') return reply({ error: 'service' });
    const id = SpreadsheetApp.getActiveSpreadsheet().getId();
    if (requests.length) Sheets.Spreadsheets.batchUpdate({ requests: requests }, id);
    const info = Sheets.Spreadsheets.get(id, { fields: 'properties.title,sheets.properties(sheetId,title,gridProperties.rowCount)' });
    return reply({ id: id, properties: info.properties, sheets: info.sheets });
  } catch (err) {
    return reply({ error: 'google', detail: String(err).slice(0, 300) });
  }
}

function reply(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
`;
const SCRIPT_URL = /^https:\/\/script\.google\.com\/(?:macros|a\/macros\/[a-z0-9.-]+)\/s\/[\w-]{20,200}\/exec$/;

type Props = { id: string; properties: { title: string }; sheets: { properties: { sheetId: number; title: string; gridProperties: { rowCount: number } } }[] };
const WHY: Record<string, string> = { key: "script_key", late: "google_error", service: "script_service", google: "google_error" };
/** Runs the requests as one all-or-nothing change and returns the tabs as they are afterwards. */
async function google(env: Env, url: string, requests: object[]): Promise<Props> {
  const body = JSON.stringify({ at: Date.now(), requests });
  const r = await fetch(env.GOOGLE_TEST_BASE ? `${env.GOOGLE_TEST_BASE}/exec` : url, {
    method: "POST", signal: AbortSignal.timeout(60_000), headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ body, sign: await hmac(await derive(env, SCRIPT_KEY), body) }),
  });
  const text = await r.text();
  let j: (Props & { error?: string; detail?: string }) | null = null;
  try { j = JSON.parse(text); } catch { /* Google answered with a web page */ }
  if (j?.sheets) return j;
  console.error(JSON.stringify({ msg: "google error", status: r.status, error: j?.error, detail: j?.detail ?? (j ? "" : text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 200)) }));
  if (j?.error) throw new Fail(502, WHY[j.error] ?? "google_error");
  if (r.status === 429) throw new Fail(502, "google_busy");
  if (r.status === 404) throw new Fail(502, "script_missing");
  // A sign-in page instead of data means the web app isn't open to the till.
  throw new Fail(502, r.status === 401 || r.status === 403 || new URL(r.url || url).hostname === "accounts.google.com" ? "script_access" : "google_error");
}

const text = (v: unknown) => ({ userEnteredValue: { stringValue: String(v ?? "") } }); // stringValue is never run as a formula
const cell = (v: unknown, kind: Col[2]) => (kind === "t" ? text(v) : { userEnteredValue: { numberValue: Number(v ?? 0) } });

async function ensureTabs(env: Env, url: string, lang: Lang, clear: boolean) {
  const info = await google(env, url, []), have = new Map(info.sheets.map((s) => [s.properties.sheetId, s.properties])), names = new Set(info.sheets.map((s) => s.properties.title));
  const requests: object[] = [];
  for (const [tab, t] of Object.entries(TABS) as [Tab, (typeof TABS)[Tab]][]) {
    const isNew = !have.has(t.gid), cols = COLS[tab];
    if (isNew) {
      let title: string = t[lang];
      for (let n = 2; names.has(title); n++) title = `${t[lang]} ${n}`;
      requests.push({ addSheet: { properties: { sheetId: t.gid, title, gridProperties: { rowCount: 1000, columnCount: cols.length, frozenRowCount: 1 } } } });
    }
    if (isNew || clear) {
      requests.push(
        { updateCells: { range: { sheetId: t.gid }, fields: "userEnteredValue" } },
        { updateCells: { start: { sheetId: t.gid, rowIndex: 0, columnIndex: 0 }, fields: "userEnteredValue,userEnteredFormat",
          rows: [{ values: cols.map((c) => ({ ...text(c[lang === "id" ? 0 : 1]), userEnteredFormat: { textFormat: { bold: true }, backgroundColorStyle: { rgbColor: { red: 0.89, green: 0.91, blue: 0.97 } } } })) }] } },
      );
    }
    if (isNew) cols.forEach((c, i) => {
      const range = { sheetId: t.gid, startColumnIndex: i, endColumnIndex: i + 1 };
      requests.push({ updateDimensionProperties: { range: { sheetId: t.gid, dimension: "COLUMNS", startIndex: i, endIndex: i + 1 }, properties: { pixelSize: c[3] }, fields: "pixelSize" } });
      const numberFormat = c[2] === "n" ? { type: "NUMBER", pattern: "#,##0" } : c[2] === "d" ? { type: "DATE_TIME", pattern: "yyyy-mm-dd hh:mm" } : { type: "TEXT" };
      requests.push({ repeatCell: { range: { ...range, startRowIndex: 1 }, cell: { userEnteredFormat: { numberFormat } }, fields: "userEnteredFormat.numberFormat" } });
    });
  }
  if (requests.length) await google(env, url, requests);
  return { info, size: new Map((Object.keys(TABS) as Tab[]).map((k) => [k, have.get(TABS[k].gid)?.gridProperties.rowCount ?? 1000])) };
}

export async function connectSheet(env: Env, url: string) {
  if (!SCRIPT_URL.test(url)) throw new Fail(400, "script_link");
  const s = await settings(env);
  const { info } = await ensureTabs(env, url, s.lang, true); // proves write access before anything is saved
  await env.DB.batch([...startRebuild(env, info.id), putSetting(env, "script_url", url), putSetting(env, "sheet_title", info.properties.title)]);
  return info.properties.title;
}

const BATCH = 400;
type Out = { id: number; tab: Tab; kind: "sale" | "void"; ref: string; line: number; row: number };

/** Sends one batch. Returns true when more is waiting. */
export async function syncOnce(env: Env): Promise<boolean> {
  const s = await settings(env), db = env.DB;
  if (!s.sheet_id) return false;
  const [q, p] = await db.batch([
    db.prepare("SELECT * FROM outbox ORDER BY id LIMIT ?").bind(BATCH),
    db.prepare("SELECT sp.seq,p.* FROM sheet_products sp JOIN products p ON p.id=sp.product_id ORDER BY sp.product_id LIMIT ?").bind(BATCH),
  ]);
  const out = q.results as unknown as Out[], prods = p.results as unknown as { seq: string; id: number; name: string; barcode: string; category: string; price: number; cost: number; stock: number; min_stock: number; track_stock: number; archived: number; updated_at: number }[];
  if (!out.length && !prods.length && !s.sheet_clear) return false;

  const { size } = await ensureTabs(env, s.script_url, s.lang, s.sheet_clear);
  if (s.sheet_clear) await putSetting(env, "sheet_clear", false).run();

  const refs = (t: Tab) => JSON.stringify([...new Set(out.filter((o) => o.tab === t).map((o) => o.ref))]);
  const [sales, items, moves] = await db.batch([
    db.prepare("SELECT * FROM sales WHERE id IN (SELECT value FROM json_each(?1)) OR id IN (SELECT value FROM json_each(?2))").bind(refs("sales"), refs("items")),
    db.prepare("SELECT * FROM sale_items WHERE sale_id IN (SELECT value FROM json_each(?))").bind(refs("items")),
    db.prepare("SELECT m.*,p.name product FROM stock_moves m JOIN products p ON p.id=m.product_id WHERE m.id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))").bind(refs("moves")),
  ]);
  type R = Record<string, any>;
  const saleBy = new Map((sales.results as R[]).map((r) => [r.id, r])), itemBy = new Map((items.results as R[]).map((r) => [`${r.sale_id}:${r.line}`, r])), moveBy = new Map((moves.results as R[]).map((r) => [String(r.id), r]));
  const w = WORDS[s.lang] as Record<string, string>;
  const date = (ms: number) => Math.round((((ms + s.tz * 3600_000) / 86400_000) + 25569) * 86400) / 86400; // Sheets counts days from 1899-12-30

  const rows: { tab: Tab; row: number; values: unknown[] }[] = [];
  for (const o of out) {
    const sign = o.kind === "void" ? -1 : 1;
    if (o.tab === "moves") {
      const m = moveBy.get(o.ref);
      if (m) rows.push({ tab: "moves", row: o.row, values: [date(m.created_at), m.product, w[m.type] ?? m.type, m.qty, m.balance, m.user_name, m.note] });
      continue;
    }
    const x = saleBy.get(o.ref);
    if (!x) continue;
    const when = date(o.kind === "void" ? x.voided_at : x.created_at);
    if (o.tab === "sales") {
      const note = o.kind === "void" ? `${x.void_reason} (${x.voided_by})` : [x.flags && `${w.flagged}: ${x.flags}`, x.offline ? "offline" : "", x.note].filter(Boolean).join(" / ");
      rows.push({ tab: "sales", row: o.row, values: [when, x.number, w[o.kind], x.user_name, sign * x.qty, sign * x.subtotal, sign * x.discount, sign * x.tax, sign * x.total, w[x.payment], sign * x.tendered, sign * x.change_due, note] });
    } else {
      const i = itemBy.get(`${o.ref}:${o.line}`);
      if (i) rows.push({ tab: "items", row: o.row, values: [when, x.number, w[o.kind], i.name, i.barcode, sign * i.qty, i.price, sign * i.total, sign * i.cost * i.qty] });
    }
  }
  for (const x of prods) {
    const state = x.archived ? "archived" : !x.track_stock ? "untracked" : x.stock <= 0 ? "out" : x.stock <= x.min_stock ? "low" : "ok";
    rows.push({ tab: "stock", row: x.id + 1, values: [x.name, x.barcode, x.category, x.price, x.cost, x.stock, x.min_stock, Math.max(0, x.stock) * x.cost, w[state], date(x.updated_at)] });
  }

  const requests: object[] = [];
  for (const tab of Object.keys(TABS) as Tab[]) {
    const mine = rows.filter((r) => r.tab === tab).sort((a, b) => a.row - b.row);
    if (!mine.length) continue;
    const sheetId = TABS[tab].gid, need = mine[mine.length - 1].row, now = size.get(tab)!;
    if (need > now) requests.push({ appendDimension: { sheetId, dimension: "ROWS", length: need - now + 1000 } });
    for (let i = 0; i < mine.length;) {
      let j = i + 1;
      while (j < mine.length && mine[j].row === mine[j - 1].row + 1) j++;
      requests.push({ updateCells: { start: { sheetId, rowIndex: mine[i].row - 1, columnIndex: 0 }, fields: "userEnteredValue",
        rows: mine.slice(i, j).map((r) => ({ values: r.values.map((v, k) => cell(v, COLS[tab][k][2])) })) } });
      i = j;
    }
  }
  if (requests.length) await google(env, s.script_url, requests);
  await db.batch([
    db.prepare("DELETE FROM outbox WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(out.map((o) => o.id))),
    // Only if nothing changed the product while this was in flight.
    db.prepare("DELETE FROM sheet_products WHERE (product_id,seq) IN (SELECT value->>0,value->>1 FROM json_each(?))").bind(JSON.stringify(prods.map((x) => [x.id, x.seq]))),
    putSetting(env, "sheet_synced_at", Date.now()), putSetting(env, "sheet_error", ""),
  ]);
  return out.length === BATCH || prods.length === BATCH;
}
