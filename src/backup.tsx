import { useState } from "preact/hooks";
import { Download, Upload } from "lucide-preact";
import { plain } from "../shared/money";
import type { Settings } from "../shared/types";
import { t } from "./i18n";
import { api, ApiError, refreshProducts, settings, stayOpen, store, toast, user } from "./store";
import { Btn, fmtTime, saveFile, Sheet } from "./ui";

type Row = Record<string, any>;
const TEXT = ["users", "products", "sales", "sale_items", "held_sales", "stock_moves", "shifts", "cash_moves", "audit"] as const;
const TABLES = [...TEXT, "product_photos"] as const;
type File_ = Record<(typeof TABLES)[number], Row[]> & { app: "nota"; format: 2; made_at: string; settings: Settings };

// The server sends and takes pictures as hex, which costs it no work. In the file they are base64, which is a third smaller.
const toB64 = (hex: string) => { let s = ""; for (let i = 0; i < hex.length; i += 2) s += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16)); return btoa(s); };
const toHex = (b64: string) => { const s = atob(b64); let h = ""; for (let i = 0; i < s.length; i++) h += s.charCodeAt(i).toString(16).padStart(2, "0"); return h.toUpperCase(); };

/** A backup can take hundreds of requests, so one hiccup must not end it. Every request here is safe to repeat. */
async function steady<T>(method: "GET" | "POST", path: string, data?: unknown): Promise<T> {
  for (let n = 0; ; n++) {
    stayOpen();
    try { return await api<T>(method, path, data, 60_000); } catch (e) {
      const { code, status } = e as ApiError;
      if (n >= 4 || !(code === "network" || status === 429 || status >= 500)) throw e;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** n));
    }
  }
}

async function collect(step: (n: number) => void): Promise<File_> {
  let n = 0;
  const all = async (table: string) => {
    const rows: Row[] = [];
    for (let after = 0; ;) {
      const r = await steady<{ rows: Row[]; next: number | null }>("GET", `/api/backup/${table}?after=${after}`);
      rows.push(...r.rows); step((n += r.rows.length));
      if (!r.next) return rows;
      after = r.next;
    }
  };
  const made_at = new Date().toISOString(), out: Row = { app: "nota", format: 2, made_at };
  let { stamp } = await steady<{ stamp: string }>("POST", "/api/backup/stamp");
  for (let tries = 1; ; tries++) {
    for (const table of TEXT) out[table] = await all(table);
    out.settings = (await all("settings"))[0];
    // A sale in between would leave the pages out of step with each other, so read them again.
    const now = (await steady<{ stamp: string }>("GET", "/api/backup/stamp")).stamp;
    if (now === stamp) break;
    if (tries === 3) throw new ApiError("backup_busy", 0);
    stamp = now;
  }
  const known = new Set(out.products.map((p: Row) => p.id));
  out.product_photos = (await all("product_photos")).filter((p) => known.has(p.product_id)).map((p) => ({ ...p, image: p.image && toB64(p.image) }));
  return out as File_;
}
const save = (f: File_, name: string) => saveFile(`${name}-${f.made_at.slice(0, 16).replace(/[T:]/g, "-")}.json`, JSON.stringify(f), "application/json");

function read(text: string): File_ {
  let f: any;
  try { f = JSON.parse(text); } catch { /* falls through */ }
  if (f?.app !== "nota" || f.format !== 2 || !f.settings || !(Date.parse(f.made_at) > 0) || !TABLES.every((x) => Array.isArray(f[x]))) throw new ApiError("bad_file", 0);
  return f;
}

/** Who the person restoring was in the file, if the shop was set up again since and gave the same owner a new identity. */
function formerSelf(f: File_, now: File_) {
  const here = new Set(now.users.map((u) => u.id)), me = user.value!;
  if (f.users.some((u) => u.id === me.id)) return undefined;
  const owners = f.users.filter((u) => u.role === "owner"), gone = owners.filter((u) => !here.has(u.id));
  const low = (s: string) => s.trim().toLowerCase(), named = gone.filter((u) => low(u.name) === low(me.name));
  return (named.length === 1 ? named[0] : owners.length === 1 ? gone[0] : undefined)?.id;
}
async function restore(f: File_, step: (n: number) => void) {
  const now = await collect(() => {}), was = formerSelf(f, now), me = user.value!.id;
  const mine = (r: Row) => (r.user_id === was ? { ...r, user_id: me } : r);
  const rows: Record<string, Row[]> = {
    ...Object.fromEntries(TABLES.map((x) => [x, f[x]])),
    // The server keeps people who are already here as they are. A file never makes anyone an owner.
    users: f.users.filter((u) => u.id !== was).map((u) => ({ ...u, role: "cashier" })),
    sales: f.sales.map(mine), held_sales: f.held_sales.map(mine), shifts: f.shifts.map(mine), cash_moves: f.cash_moves.map(mine),
  };
  const inFile = new Map(rows.sales.map((s) => [s.id, s.voided_at]));
  if (now.sales.some((s) => !inFile.has(s.id) || inFile.get(s.id) !== s.voided_at)) throw new ApiError("restore_sales", 0); // the server checks this again
  if (now.products.length || now.sales.length) await save(now, "nota-sebelum-dipulihkan");

  const job = crypto.randomUUID();
  let parts = 0, sent = 0;
  for (const table of TABLES) {
    let batch: Row[] = [], size = 0;
    const send = async () => { if (batch.length) await steady("POST", `/api/restore/${job}/${parts++}`, { table, rows: batch }); step((sent += batch.length)); batch = []; size = 0; };
    for (const r of rows[table]) {
      let row = r;
      if (table === "product_photos" && r.image) try { row = { ...r, image: toHex(r.image) }; } catch { throw new ApiError("bad_file", 0); }
      const len = JSON.stringify(row).length;
      if (batch.length === 500 || (batch.length && size + len > 500_000)) await send();
      batch.push(row); size += len;
    }
    await send();
  }
  await steady("POST", `/api/restore/${job}`, { parts, settings: f.settings, made_at: Date.parse(f.made_at) });
  const m = await api<{ settings: Settings }>("GET", "/api/me");
  settings.value = m.settings; store("settings", m.settings);
  await refreshProducts();
}
/** Roughly how many rows the database will count as written, indexes included. The free plan allows 100,000 a day. */
const writes = (f: File_) => f.sales.length * 6 + f.sale_items.length + f.held_sales.length * 3 + f.stock_moves.length * 3 + f.products.length * 3 + f.product_photos.length * 3 + f.shifts.length * 3 + f.cash_moves.length * 3 + f.audit.length;

export function Backup({ close }: { close: () => void }) {
  const [n, setN] = useState(0), [busy, setBusy] = useState(false), [f, setF] = useState<File_ | null>(null);
  const run = (work: () => Promise<void>) => async () => { setBusy(true); setN(0); try { await work(); } finally { setBusy(false); } };
  const count = n > 0 && <p class="note" role="status">{t("backup_rows", { n: plain(n) })}</p>;
  if (f) return (
    <Sheet title={t("restore_title")} close={busy ? undefined : () => setF(null)} foot={<><button class="btn" type="button" disabled={busy} onClick={() => setF(null)}>{t("cancel")}</button>
      <Btn kind="danger grow" run={run(async () => { await restore(f, setN); toast(t("restore_done")); close(); })}>{t("restore_go")}</Btn></>}>
      <dl class="facts"><dt>{t("store_name")}</dt><dd>{String(f.settings.store_name)}</dd><dt>{t("restore_made")}</dt><dd>{fmtTime(Date.parse(f.made_at))}</dd>
        <dt>{t("item_short")}</dt><dd>{plain(f.products.length)}</dd><dt>{t("sales")}</dt><dd>{plain(f.sales.length)}</dd><dt>{t("photos")}</dt><dd>{plain(f.product_photos.filter((p) => p.image).length)}</dd></dl>
      <p>{t("restore_text")}</p><p>{t("restore_people")}</p>
      {writes(f) > 60_000 && <p class="note warn">{t("restore_big")}</p>}
      {count}
    </Sheet>
  );
  return (
    <Sheet title={t("backup")} close={busy ? undefined : close} foot={<Btn kind="main big" icon={Download} run={run(async () => { await save(await collect(setN), "nota"); })}>{t("backup_get")}</Btn>}>
      <p>{t("backup_text")}</p><p class="hint">{t("backup_safe")}</p>{count}
      <label class="btn file"><Upload size={20} />{t("restore_pick")}<input type="file" accept=".json,application/json" disabled={busy} onChange={async (e) => {
        const el = e.currentTarget, file = el.files?.[0];
        if (file) try { setF(read(await file.text())); setN(0); } catch { toast(t("e_bad_file"), { bad: true }); }
        el.value = "";
      }} /></label>
    </Sheet>
  );
}
