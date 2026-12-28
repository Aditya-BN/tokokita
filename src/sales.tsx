import { useEffect, useState } from "preact/hooks";
import { Banknote, ChevronRight, Landmark, QrCode, ReceiptText, Search, WifiOff } from "lucide-preact";
import { plain, rupiah } from "../shared/money";
import type { Payment, Sale, Shift } from "../shared/types";
import { lang, t, type Key } from "./i18n";
import { ReceiptView } from "./receipt";
import { api, ApiError, explain, flush, hasSession, isOwner, queue, tick, user } from "./store";
import { Btn, Empty, Field, fmtTime, Pick, range, Sheet, type Range } from "./ui";

export function Sales() {
  const [tab, setTab] = useState<"summary" | "receipts">(isOwner.value && !queue.value.length ? "summary" : "receipts");
  return (
    <div class="page">
      <div class="bar"><h1>{t("sales")}</h1>{isOwner.value && <Pick label={t("sales")} value={tab} set={setTab} options={[["summary", t("summary")], ["receipts", t("receipts")]]} />}</div>
      <Held />
      {tab === "summary" && isOwner.value ? <Summary /> : <Receipts />}
    </div>
  );
}

export const flagText = (f: string) => f.split(",").filter(Boolean).map((x) => t(`f_${x}` as Key)).join(", ");

/** Offline sales with a price or discount the shop didn't allow. They count nowhere until the owner decides. */
function Held() {
  const [rows, set] = useState<Sale[]>([]), [open, setOpen] = useState<Sale | null>(null);
  useEffect(() => { if (hasSession.value) api<{ sales: Sale[] }>("GET", "/api/held").then((r) => set(r.sales)).catch(() => {}); else set([]); }, [tick.value, hasSession.value]);
  const decide = async (what: "approve" | "reject") => {
    try { await api("POST", `/api/held/${open!.id}/${what}`); setOpen(null); } finally { tick.value = { ...tick.value, sale: tick.value.sale + 1 }; }
  };
  return <>
    {rows.length > 0 && <section class="unsent held"><header><h2>{t("held_title")}</h2></header>
      <ul class="goods">{rows.map((s) => <li key={s.id}><button type="button" class="cell" onClick={() => setOpen(s)}><span class="who"><b>{rupiah(s.total)}</b><small>{fmtTime(s.created_at)}, {s.user_name}, {flagText(s.flags)}</small></span><ChevronRight size={20} /></button></li>)}</ul></section>}
    {open && <Sheet title={t("held_title")} close={() => setOpen(null)} foot={isOwner.value && <><Btn kind="danger" run={() => decide("reject")}>{t("held_no")}</Btn><Btn kind="main grow" run={() => decide("approve")}>{t("held_yes")}</Btn></>}>
      <p class="note warn"><b>{open.user_name}, {fmtTime(open.created_at)}:</b> {flagText(open.flags)}</p>
      <table class="grid"><tbody>{open.items!.map((i) => <tr key={i.line}><td>{i.name}<small>{plain(i.qty)} x {rupiah(i.price)}{i.shop_price !== i.price && `, ${t("held_shop", { price: rupiah(i.shop_price!) })}`}</small></td><td class="r"><b>{rupiah(i.total)}</b></td></tr>)}
        {open.discount > 0 && <tr><td>{t("discount")}</td><td class="r">-{rupiah(open.discount)}</td></tr>}
        <tr><td><b>{t("total")}</b><small>{t(open.payment)}</small></td><td class="r"><b>{rupiah(open.total)}</b></td></tr></tbody></table>
      <p>{t(isOwner.value ? "held_text" : "held_wait")}</p></Sheet>}
  </>;
}

function Receipts() {
  const [r, setR] = useState<Range>("today"), [q, setQ] = useState(""), [rows, set] = useState<Sale[] | null>(null), [err, setErr] = useState("");
  const [more, setMore] = useState(false), [open, setOpen] = useState<Sale | null>(null);
  const get = async (before = 0) => {
    const [from, to] = q ? [0, 9e15] : range(r);
    const { sales } = await api<{ sales: Sale[] }>("GET", `/api/sales?from=${from}&to=${to}&before=${before}&q=${encodeURIComponent(q)}`);
    set((x) => [...(before ? x ?? [] : []), ...sales]); setMore(sales.length === 50); setErr("");
  };
  useEffect(() => { if (!hasSession.value) return; const id = setTimeout(() => get().catch((e) => { setErr(explain(e)); set([]); }), q ? 300 : 0); return () => clearTimeout(id); }, [r, q, tick.value, hasSession.value]);
  return (
    <>
      {queue.value.length > 0 && <section class="unsent"><header><h2>{t("unsent")}</h2>{hasSession.value && <Btn run={flush}>{t("send_now")}</Btn>}</header>
        <ul class="goods">{queue.value.map((s) => <li key={s.id}><button type="button" class="cell" onClick={() => setOpen(s.local)}><span class="who"><b>{rupiah(s.local.total)}</b><small>{fmtTime(s.created_at)}{s.user.id !== user.value?.id && `, ${t("other_user", { name: s.user.name })}`}{s.error && `, ${explain(new ApiError(s.error, 400))}`}</small></span></button></li>)}</ul></section>}
      {!hasSession.value ? <Empty icon={WifiOff} title={t("need_online")} /> : <>
        <div class="find"><Pick label={t("history")} value={r} set={(v) => { setQ(""); setR(v); }} options={[["today", t("today")], ["yesterday", t("yesterday")], ["days7", t("days7")], ["days30", t("days30")]]} />
          <div class="search"><Search size={20} /><input type="search" placeholder={t("find_no")} aria-label={t("find_no")} value={q} maxLength={20} onInput={(e) => setQ(e.currentTarget.value.trim())} /></div></div>
        {err ? <Empty icon={WifiOff} title={err} /> : !rows ? <p class="hint">{t("loading")}</p> : !rows.length ? <Empty icon={ReceiptText} title={t("no_sales")} /> : (
          <ul class="goods">{rows.map((s) => <li key={s.id} class={s.voided_at ? "void" : ""}><button type="button" class="cell" onClick={() => setOpen(s)}>
            <i class="disc small">{s.payment === "cash" ? <Banknote size={20} /> : s.payment === "qris" ? <QrCode size={20} /> : <Landmark size={20} />}</i>
            <span class="who"><b>{rupiah(s.total)}</b><small>{s.number}, {(r === "today" ? fmtTime(s.created_at, false) : fmtTime(s.created_at).replace(/ \d{4},?/, ","))}{isOwner.value && `, ${s.user_name}`}</small></span>
            {s.voided_at ? <span class="tag red">{t("voided")}</span> : s.flags ? <span class="tag">{t("flag")}</span> : null}<ChevronRight size={20} /></button></li>)}</ul>)}
        {more && rows && <Btn run={() => get(rows[rows.length - 1].created_at)}>{t("load_more")}</Btn>}
      </>}
      {open && <SaleSheet sale={open} close={() => setOpen(null)} />}
    </>
  );
}

function SaleSheet({ sale, close }: { sale: Sale; close: () => void }) {
  const [s, set] = useState(sale), [ask, setAsk] = useState(false), [why, setWhy] = useState("");
  useEffect(() => { if (!sale.items) api<{ sale: Sale }>("GET", `/api/sales/${sale.id}`).then((r) => set(r.sale)).catch(() => {}); }, []);
  return (
    <Sheet title={s.number || t("unsent")} close={close} foot={isOwner.value && hasSession.value && s.number && !s.voided_at && <button class="btn danger" type="button" onClick={() => setAsk(true)}>{t("void")}</button>}>
      {s.voided_at && <p class="note warn"><b>{t("voided")}</b> {fmtTime(s.voided_at)} {t("by", { name: s.voided_by ?? "" })}: {s.void_reason}</p>}
      {s.flags && <p class="note warn"><b>{t("flag")}:</b> {flagText(s.flags)}</p>}
      {!!s.offline && s.number && <p class="note">{t("offline_sale")}</p>}
      {s.items ? <ReceiptView sale={s} /> : <p class="hint">{t("loading")}</p>}
      {ask && <Sheet title={t("void")} close={() => setAsk(false)} foot={<Btn kind="danger grow" disabled={why.trim().length < 3} run={async () => { set((await api<{ sale: Sale }>("POST", `/api/sales/${s.id}/void`, { reason: why })).sale); setAsk(false); tick.value = { ...tick.value, sale: tick.value.sale + 1 }; }}>{t("void")}</Btn>}>
        <p>{t("void_q")}</p><Field label={t("reason")}><input autofocus value={why} maxLength={200} onInput={(e) => setWhy(e.currentTarget.value)} /></Field></Sheet>}
    </Sheet>
  );
}

type Group = { k: string | number; n: number; total: number };
type R = {
  hourly: boolean; sum: { n: number; total: number; tax: number; discount: number; qty: number; flagged: number; cost: number; profit: number };
  payments: (Group & { k: Payment })[]; buckets: Group[]; top: { id: number; name: string; qty: number; total: number }[]; staff: Group[];
  voids: { n: number; total: number }; shifts: Shift[]; stock: { value: number; low: number };
};

function Summary() {
  const [r, setR] = useState<Range>("today"), [d, set] = useState<R | null>(null), [err, setErr] = useState("");
  const [from, to] = range(r);
  useEffect(() => { if (hasSession.value) api<R>("GET", `/api/report?from=${from}&to=${to}`).then((x) => { set(x); setErr(""); }, (e) => setErr(explain(e))); }, [r, tick.value, hasSession.value]);
  return (
    <>
      <Pick label={t("report")} value={r} set={setR} options={[["today", t("today")], ["yesterday", t("yesterday")], ["days7", t("days7")], ["days30", t("days30")], ["month", t("month")]]} />
      {!hasSession.value ? <Empty icon={WifiOff} title={t("need_online")} /> : err ? <Empty icon={WifiOff} title={err} /> : !d ? <p class="hint">{t("loading")}</p> : <Body d={d} from={from} to={to} />}
    </>
  );
}

function Body({ d, from, to }: { d: R; from: number; to: number }) {
  const s = d.sum;
  const share = (n: number) => (s.total ? Math.round((n / s.total) * 100) : 0);
  return <>
    <div class="figures">
      <div class="lead"><span>{t("revenue")}</span><strong>{rupiah(s.total)}</strong></div>
      <div><span>{t("profit")}</span><strong>{rupiah(s.profit)}</strong><small>{t("profit_note")}</small></div>
      <div><span>{t("transactions")}</span><strong>{plain(s.n)}</strong></div>
      <div><span>{t("average")}</span><strong>{rupiah(s.n ? s.total / s.n : 0)}</strong></div>
      <div><span>{t("stock_value")}</span><strong>{rupiah(d.stock.value)}</strong><small>{t("low_n", { n: d.stock.low })}</small></div>
    </div>
    {s.flagged > 0 && <p class="note warn">{t("flagged_n", { n: s.flagged })}</p>}
    <section class="block"><h2>{d.hourly ? t("by_hour") : t("by_day")}</h2>{s.n ? <Bars d={d} from={from} to={to} /> : <p class="hint">{t("no_sales")}</p>}</section>
    <div class="cols">
      <section class="block"><h2>{t("top")}</h2>{d.top.length ? <table class="grid"><tbody>{d.top.map((x) => <tr key={x.id}><td>{x.name}</td><td class="r">{plain(x.qty)}</td><td class="r"><b>{rupiah(x.total)}</b></td></tr>)}</tbody></table> : <p class="hint">{t("no_sales")}</p>}</section>
      <section class="block"><h2>{t("payments")}</h2><table class="grid"><tbody>{d.payments.map((x) => <tr key={x.k}><td>{t(x.k)}</td><td class="r">{share(x.total)}%</td><td class="r"><b>{rupiah(x.total)}</b></td></tr>)}{d.voids.n > 0 && <tr class="void"><td>{t("voids")} ({d.voids.n})</td><td /><td class="r">{rupiah(d.voids.total)}</td></tr>}</tbody></table>
        <h2>{t("staff")}</h2><table class="grid"><tbody>{d.staff.map((x) => <tr key={x.k}><td>{x.k}</td><td class="r">{plain(x.n)}</td><td class="r"><b>{rupiah(x.total)}</b></td></tr>)}</tbody></table></section>
    </div>
    {d.shifts.length > 0 && <section class="block"><h2>{t("shifts")}</h2><table class="grid"><thead><tr><th>{t("cashier")}</th><th class="r">{t("expected")}</th><th class="r">{t("counted")}</th><th class="r">{t("difference")}</th></tr></thead>
      <tbody>{d.shifts.map((x) => { const diff = (x.counted_cash ?? 0) - (x.expected_cash ?? 0); return <tr key={x.id}><td>{x.user_name}<small>{fmtTime(x.opened_at)}</small></td>{x.closed_at ? <><td class="r">{plain(x.expected_cash!)}</td><td class="r">{plain(x.counted_cash!)}</td><td class="r"><b class={diff < 0 ? "bad" : ""}>{diff > 0 ? "+" : ""}{plain(diff)}</b></td></> : <td colSpan={3} class="r">{t("still_open")}</td>}</tr>; })}</tbody></table></section>}
  </>;
}

const short = (n: number) => { const id = lang.value === "id"; for (const [v, i, e] of [[1e9, "M", "B"], [1e6, "jt", "M"], [1e3, "rb", "K"]] as const) if (n >= v) return `${(n / v).toLocaleString(id ? "id-ID" : "en-GB", { maximumFractionDigits: 1 })}${id ? ` ${i}` : e}`; return plain(n); };

function Bars({ d, from, to }: { d: R; from: number; to: number }) {
  const [at, setAt] = useState<number | null>(null);
  const got = new Map(d.buckets.map((b) => [Number(b.k), b]));
  const day0 = Math.round((from + 9 * 3600_000) / 86400_000); // any shop zone, UTC+7 to UTC+9
  const days = Math.round((to - from) / 86400_000);
  let keys = Array.from({ length: d.hourly ? 24 : days }, (_, i) => (d.hourly ? i : day0 + i));
  if (d.hourly) { const used = d.buckets.map((b) => Number(b.k)); const a = Math.min(8, ...used), z = Math.max(20, ...used); keys = keys.filter((k) => k >= a && k <= z); }
  const name = (k: number, long = false) => d.hourly ? (long ? `${String(k).padStart(2, "0")}.00 - ${String(k).padStart(2, "0")}.59` : String(k).padStart(2, "0")) : new Date(k * 86400_000).toLocaleDateString(lang.value === "id" ? "id-ID" : "en-GB", { timeZone: "UTC", day: "numeric", month: "short", ...(long ? { weekday: "long" } : {}) });
  const peak = Math.max(...d.buckets.map((b) => b.total), 1), mag = 10 ** Math.floor(Math.log10(peak));
  const step = [0.2, 0.5, 1, 2, 5].map((x) => x * mag).find((x) => peak / x <= 4)!, top = Math.ceil(peak / step) * step;
  const W = 720, H = 220, L = 78, B = 24, T = 8, slot = (W - L) / keys.length, w = Math.min(24, slot - 2), y = (v: number) => T + (H - T - B) * (1 - v / top);
  const every = Math.ceil(keys.length / 12), hit = at === null ? null : got.get(keys[at]);
  return <>
    <div class="chart" onPointerLeave={() => setAt(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={d.hourly ? t("by_hour") : t("by_day")}>
        {Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step).map((v) => <g key={v}><line x1={L} x2={W} y1={y(v)} y2={y(v)} class={v ? "gridline" : "base"} /><text x={L - 8} y={y(v) + 4} text-anchor="end">{short(v)}</text></g>)}
        {keys.map((k, i) => { const v = got.get(k)?.total ?? 0, x = L + slot * i + (slot - w) / 2, h = y(0) - y(v), r = Math.min(4, h, w / 2);
          return <g key={k}>{v > 0 && <path class={at === i ? "bar on" : "bar"} d={`M${x} ${y(0)}V${y(v) + r}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}V${y(0)}z`} />}
            {i % every === 0 && <text x={x + w / 2} y={H - 6} text-anchor="middle">{name(k)}</text>}
            <rect x={L + slot * i} y={T} width={slot} height={H - T - B} fill="transparent" onPointerEnter={() => setAt(i)} onPointerDown={() => setAt(i)} /></g>; })}
      </svg>
      {at !== null && <div class={`tip ${at > keys.length / 2 ? "left" : ""}`} ref={(el) => { if (el) el.style.left = `${((L + slot * (at + 0.5)) / W) * 100}%`; }}><small>{name(keys[at], true)}</small><b>{rupiah(hit?.total ?? 0)}</b><small>{t("transactions")}: {hit?.n ?? 0}</small></div>}
    </div>
    <details><summary>{t("see_table")}</summary><table class="grid"><thead><tr><th>{d.hourly ? t("hour") : t("day")}</th><th class="r">{t("transactions")}</th><th class="r">{t("revenue")}</th></tr></thead><tbody>{d.buckets.map((b) => <tr key={b.k}><td>{name(Number(b.k), true)}</td><td class="r">{plain(b.n)}</td><td class="r">{rupiah(b.total)}</td></tr>)}</tbody></table></details>
  </>;
}
