import { t, type Key } from "./i18n";

export function parseCsv(text: string): string[][] {
  text = text.replace(/^\ufeff/, "");
  const head = text.slice(0, text.indexOf("\n") + 1 || undefined);
  const sep = [";", "\t", ","].reduce((a, b) => (head.split(b).length > head.split(a).length ? b : a), ",");
  const rows: string[][] = [];
  let row: string[] = [], cur = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else quoted = false; } else cur += c; }
    else if (c === '"' && !cur) quoted = true;
    else if (c === sep) { row.push(cur); cur = ""; }
    else if (c === "\n") { row.push(cur.replace(/\r$/, "")); rows.push(row); row = []; cur = ""; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur.replace(/\r$/, "")); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
const quote = (v: unknown) => {
  let s = String(v ?? "");
  if (typeof v === "string" && /^[=+\-@\t]/.test(s)) s = `'${s}`; // spreadsheets would run it as a formula
  return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows: unknown[][]) => "\ufeff" + rows.map((r) => r.map(quote).join(",")).join("\r\n");

export const HEAD = ["nama", "barcode", "kategori", "harga_jual", "harga_modal", "stok", "batas_minimum"];
const ALIAS: Record<string, string[]> = {
  name: ["nama", "name", "nama barang", "barang", "product"], barcode: ["barcode", "kode"], category: ["kategori", "category"],
  price: ["harga jual", "harga", "price", "selling price"], cost: ["harga modal", "modal", "cost", "cost price"],
  stock: ["stok", "stock", "qty", "opening stock"], min_stock: ["batas minimum", "min stock", "minimum", "low stock level"],
};
export type ImportRow = { name: string; barcode: string; category: string; price: number; cost: number; stock: number; min_stock: number };
/** Accepts 12500, 12.500, 12,500, Rp12.500 and 12.500,00. */
export function amount(s: string): number | null {
  s = s.trim().replace(/^rp\.?\s*/i, "").replace(/\s/g, "");
  if (s === "") return 0;
  s = s.replace(/[.,]\d{1,2}$/, "");
  if (!/^\d+$/.test(s) && !/^\d{1,3}([.,]\d{3})+$/.test(s)) return null;
  return Number(s.replace(/\D/g, ""));
}
export function readProducts(text: string): { rows: ImportRow[]; errors: string[] } {
  const all = parseCsv(text), head = (all[0] ?? []).map((h) => h.trim().toLowerCase().replace(/_/g, " "));
  const col = Object.fromEntries(Object.entries(ALIAS).map(([k, names]) => [k, head.findIndex((h) => names.includes(h))]));
  if (col.name < 0 || col.price < 0) return { rows: [], errors: [t("no_columns")] };
  const rows: ImportRow[] = [], errors: string[] = [];
  all.slice(1).forEach((r, i) => {
    const get = (k: string) => (col[k] < 0 ? "" : (r[col[k]] ?? "").trim());
    const fail = (k: Key, v?: Record<string, string>) => errors.push(t("import_row", { n: i + 2, why: t(k, v) }));
    if (!get("name")) return fail("need_name");
    if (!get("price") || amount(get("price")) === null) return fail("need_price");
    for (const k of ["cost", "stock", "min_stock"]) if (amount(get(k)) === null) return fail("need_number", { col: head[col[k]] });
    rows.push({ name: get("name"), barcode: get("barcode").replace(/^'/, ""), category: get("category"), price: amount(get("price"))!, cost: amount(get("cost"))!, stock: amount(get("stock"))!, min_stock: amount(get("min_stock"))! });
  });
  return { rows, errors };
}
