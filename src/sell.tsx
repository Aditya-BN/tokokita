import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { signal } from "@preact/signals";
import { Banknote, Camera as CameraIcon, Check as Tick, ChevronDown, Delete, FileSpreadsheet, Landmark, Minus, Pause, Percent, Plus, QrCode, ReceiptText, ScanLine, Search, ShoppingBasket, SquarePen, Trash2 } from "lucide-preact";
import { inWords, plain, rupiah } from "../shared/money";
import type { Payment, Product, Sale } from "../shared/types";
import { beep, Camera, listenForScanner } from "./camera";
import { Delivery } from "./delivery";
import { lang, t } from "./i18n";
import { ReceiptView } from "./receipt";
import { Import, ProductForm } from "./stock";
import { add, byId, cart, clearWithUndo, hasSession, held, hold, isOwner, lines, products, resume, sell, setQty, settings, sums, toast } from "./store";
import { Btn, Empty, Field, fmtTime, Num, Pick, Row, Sheet, Thumb } from "./ui";

/** The camera button in the phone's tab bar opens this from any screen. */
export const cameraOpen = signal(false);

export function Sell() {
  const [q, setQ] = useState(""), [cat, setCat] = useState(""), [open, setOpen] = useState(false), [paying, setPaying] = useState(false), [heldOpen, setHeldOpen] = useState(false), [create, setCreate] = useState<{ barcode?: string; photo?: boolean } | null>(null);
  const live = products.value.filter((p) => !p.archived);
  const cats = useMemo(() => [...new Set(live.map((p) => p.category).filter(Boolean))].sort(), [products.value]);
  const needle = q.trim().toLowerCase();
  const shown = live.filter((p) => (!cat || p.category === cat) && (!needle || p.name.toLowerCase().includes(needle) || p.barcode.includes(needle)));
  const count = lines.value.reduce((n, l) => n + l.qty, 0);

  const found = (code: string) => {
    // UPC-A codes are sometimes read as EAN-13 with a leading zero.
    const p = live.find((x) => x.barcode && (x.barcode === code || `0${x.barcode}` === code || x.barcode === `0${code}`));
    if (!p) { beep(false); toast(t("unknown_code", { code }), { bad: true, ...(isOwner.value && hasSession.value ? { action: { label: t("register"), run: () => { cameraOpen.value = false; setCreate({ barcode: code }); } } } : {}) }); return; }
    const ok = add(p.id); beep(ok);
    if (ok) toast(t("added", { name: p.name }));
  };
  const onScan = useRef(found);
  onScan.current = found; // one listener throughout, so a live stock update can't cut a scan in half
  useLayoutEffect(() => listenForScanner((c) => onScan.current(c)), []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (e.key === "F2") { e.preventDefault(); document.getElementById("find")?.focus(); }
      if (e.key === "F4" && lines.value.length) { e.preventDefault(); setPaying(true); }
    };
    addEventListener("keydown", h); return () => removeEventListener("keydown", h);
  }, []);

  return (
    <div class="till">
      <section class="shelf">
        <div class="find">
          <div class="search"><Search size={20} /><input id="find" type="search" autocomplete="off" placeholder={t("search")} aria-label={t("search")} value={q} onInput={(e) => setQ(e.currentTarget.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && shown.length === 1) { add(shown[0].id); setQ(""); } }} /><kbd>F2</kbd></div>
          <button class="btn main wide-only" type="button" onClick={() => (cameraOpen.value = true)}><ScanLine size={20} />{t("scan")}</button>
        </div>
        {cats.length > 1 && <div class="cats"><button type="button" aria-pressed={!cat} onClick={() => setCat("")}>{t("all")}</button>{cats.map((c) => <button type="button" key={c} aria-pressed={c === cat} onClick={() => setCat(c === cat ? "" : c)}>{c}</button>)}</div>}
        {!live.length ? (isOwner.value && hasSession.value ? <Start create={setCreate} /> : <Empty icon={ShoppingBasket} title={t("empty_products")} text={t("ask_owner")} />)
          : !shown.length ? <Empty icon={Search} title={t("none_found", { q })} />
          : <div class="tiles">{shown.slice(0, 240).map((p) => <Tile key={p.id} p={p} />)}</div>}
      </section>

      <aside class={`nota-wrap ${open ? "open" : ""}`} onClick={(e) => { if (e.target === e.currentTarget) setOpen(false); }}><Nota pay={() => setPaying(true)} close={() => setOpen(false)} showHeld={() => setHeldOpen(true)} /></aside>
      {count > 0 && !open && (
        <div class="peek"><button type="button" class="peek-open" onClick={() => setOpen(true)}><span class="count">{plain(count)}</span><span><small>{t("open_nota")}</small><b>{rupiah(sums.value.total)}</b></span></button>
          <button type="button" class="peek-pay" onClick={() => setPaying(true)}>{t("pay")}</button></div>
      )}
      {!count && held.value.length > 0 && !open && (
        // On a phone an empty nota stays closed, so held ones need a way in of their own.
        <div class="peek"><button type="button" class="peek-open" onClick={() => setHeldOpen(true)}><span class="count">{held.value.length}</span><span><b>{t("held")}</b></span></button></div>
      )}
      {heldOpen && <Sheet title={t("held")} close={() => setHeldOpen(false)}><ul class="menu">{held.value.map((h, i) => (
        <Row key={h.at} icon={Pause} title={fmtTime(h.at, false)} text={h.lines.map((l) => byId.value.get(l.id)?.name).filter(Boolean).join(", ")} on={() => { resume(i); setHeldOpen(false); setOpen(true); }} />))}</ul></Sheet>}
      {cameraOpen.value && <Camera mode="sell" title={t("sell")} onCode={(c) => { found(c); }} onProduct={(p) => add(p.id)} close={() => (cameraOpen.value = false)} done={() => { cameraOpen.value = false; setPaying(true); }} />}
      {paying && <Pay close={(sold) => { setPaying(false); if (sold) setOpen(false); }} />}
      {create && <ProductForm {...create} close={() => setCreate(null)} />}
    </div>
  );
}

/** First day in the shop: four ways to get products in. */
function Start({ create }: { create: (x: { photo?: boolean }) => void }) {
  const [imp, setImp] = useState(false), [del, setDel] = useState(false);
  return (
    <div class="start">
      <h1>{t("start_title")}</h1><p>{t("start_text")}</p>
      <ul class="menu">
        <Row icon={CameraIcon} title={t("start_photo")} text={t("start_photo_t")} on={() => create({ photo: true })} />
        <Row icon={ReceiptText} title={t("delivery")} text={t("start_receipt_t")} on={() => setDel(true)} />
        <Row icon={FileSpreadsheet} title={t("start_csv")} text={t("start_csv_t")} on={() => setImp(true)} />
        <Row icon={SquarePen} title={t("start_manual")} text={t("start_manual_t")} on={() => create({})} />
      </ul>
      {imp && <Import close={() => setImp(false)} />}{del && <Delivery close={() => setDel(false)} />}
    </div>
  );
}

function Tile({ p }: { p: Product }) {
  const n = cart.value.lines.find((l) => l.id === p.id)?.qty ?? 0;
  const out = !!p.track_stock && p.stock <= 0, low = !!p.track_stock && !out && p.stock <= p.min_stock;
  return (
    <div class={`tile ${out ? "out" : ""} ${n ? "in" : ""}`}>
      <button type="button" class="hit" onClick={() => add(p.id)}>
        <Thumb p={p} big />
        <span class="n">{p.name}</span>
        <span class="p">{rupiah(p.price)}</span>
        {!!p.track_stock && <span class={`s ${out ? "none" : low ? "low" : ""}`}>{out ? t("out") : t("left", { n: plain(p.stock) })}</span>}
      </button>
      {n > 0 && <><span class="q" aria-label={`${n}`}>{plain(n)}</span><button type="button" class="less" aria-label={`- ${p.name}`} onClick={() => setQty(p.id, n - 1)}><Minus size={18} /></button></>}
    </div>
  );
}

function Nota({ pay, close, showHeld }: { pay: () => void; close: () => void; showHeld: () => void }) {
  const [disc, setDisc] = useState(false);
  const s = sums.value, ls = lines.value, g = settings.value;
  return (
    <div class="nota">
      <header>
        <button class="round only-phone" type="button" aria-label={t("back")} onClick={close}><ChevronDown size={24} /></button>
        <h2>{t("nota")}</h2>
        {held.value.length > 0 && <button class="chip" type="button" onClick={showHeld}><Pause size={16} />{held.value.length}<span class="sr">{t("held")}</span></button>}
        {ls.length > 0 && <button class="round" type="button" aria-label={t("clear")} onClick={clearWithUndo}><Trash2 size={20} /></button>}
      </header>
      <div class="lines">
        {!ls.length ? <Empty icon={ShoppingBasket} title={t("empty_cart")} /> : <ul>{ls.map((l) => (
          <li key={l.id}><Thumb p={l.p} /><div><b>{l.p.name}</b><small>{plain(l.price)}</small></div>
            <div class="step"><button type="button" aria-label={`- ${l.p.name}`} onClick={() => setQty(l.id, l.qty - 1)}><Minus size={18} /></button>
              <input inputMode="numeric" aria-label={`${t("qty")}: ${l.p.name}`} value={l.qty} onFocus={(e) => e.currentTarget.select()} onChange={(e) => { setQty(l.id, Number(e.currentTarget.value.replace(/\D/g, "")) || 0); e.currentTarget.value = String(cart.value.lines.find((x) => x.id === l.id)?.qty ?? 0); }} />
              <button type="button" aria-label={`+ ${l.p.name}`} onClick={() => setQty(l.id, l.qty + 1)}><Plus size={18} /></button></div>
            <strong>{plain(l.total)}</strong></li>))}</ul>}
      </div>
      <footer>
        {ls.length > 0 && <div class="row"><button class="chip" type="button" onClick={() => setDisc(true)}><Percent size={16} />{t("discount")}</button><button class="chip" type="button" onClick={hold}><Pause size={16} />{t("hold")}</button></div>}
        {(s.discount > 0 || (s.tax > 0 && !g.tax_inclusive)) && <dl><dt>{t("subtotal")}</dt><dd>{plain(s.subtotal)}</dd></dl>}
        {s.discount > 0 && <dl><dt>{t("discount")}</dt><dd>-{plain(s.discount)}</dd></dl>}
        {s.tax > 0 && <dl><dt>{g.tax_inclusive ? t("tax_in") : t("tax")} {g.tax_rate / 100}%</dt><dd>{plain(s.tax)}</dd></dl>}
        <div class="sum"><span>{t("total")}</span><strong>{rupiah(s.total)}</strong></div>
        <button class="btn main big" type="button" disabled={!ls.length} onClick={pay}>{t("pay")}<kbd>F4</kbd></button>
      </footer>
      {disc && <DiscountForm close={() => setDisc(false)} />}
    </div>
  );
}

function DiscountForm({ close }: { close: () => void }) {
  const d = cart.value.discount, cap = isOwner.value ? 100 : settings.value.cashier_discount;
  const [type, setType] = useState(d.type), [value, setValue] = useState<number | null>(d.value || null);
  return (
    <Sheet title={t("discount")} close={close} foot={<Btn kind="main big" run={() => {
      const v = value ?? 0, off = type === "percent" ? v : (v / Math.max(1, sums.value.subtotal)) * 100;
      if (v && off > cap) return toast(t("e_discount_limit", { max: cap }), { bad: true });
      cart.value = { ...cart.value, discount: { type, value: type === "percent" ? Math.min(100, v) : v } }; close();
    }}>{t("apply")}</Btn>}>
      <Pick label={t("discount")} value={type} set={(v) => { setType(v); setValue(null); }} options={[["amount", t("amount_mode")], ["percent", t("percent_mode")]]} />
      <Field label={t("discount")} hint={cap < 100 ? t("e_discount_limit", { max: cap }) : ""}><Num value={value} on={setValue} money={type === "amount"} auto /></Field>
    </Sheet>
  );
}

const touch = matchMedia("(pointer: coarse)").matches;
function Pay({ close }: { close: (sold: boolean) => void }) {
  const total = sums.value.total;
  const [how, setHow] = useState<Payment>("cash"), [got, setGot] = useState<number | null>(null), [note, setNote] = useState(""), [noting, setNoting] = useState(false);
  const [done, setDone] = useState<{ sale: Sale; offline: boolean } | null>(null);
  if (done) return (
    <Sheet title={t("sold")} plainHead close={() => close(true)} foot={<button class="btn main big" type="button" autofocus onClick={() => close(true)}>{t("new_sale")}</button>}>
      <div class="done"><i class="tick"><Tick size={34} strokeWidth={3} /></i>
        {done.sale.payment === "cash" ? <><span>{t("change")}</span><strong>{rupiah(done.sale.change_due)}</strong></> : <><span>{t(done.sale.payment)}</span><strong>{rupiah(done.sale.total)}</strong></>}</div>
      {done.offline && <p class="note warn">{t("sold_offline")}</p>}
      <ReceiptView sale={done.sale} auto />
    </Sheet>
  );
  const paid = got ?? total, enough = how !== "cash" || paid >= total;
  // Notes a customer is likely to hand over for this total.
  const quick = [...new Set([5000, 10000, 20000, 50000, 100000].map((n) => Math.ceil(total / n) * n))].filter((n) => n > total).sort((a, b) => a - b).slice(0, 3);
  const finish = async () => { if (enough) setDone(await sell(how, how === "cash" ? paid : total, note)); };
  const key = (k: string) => setGot((g) => { const s = k === "back" ? String(g ?? "").slice(0, -1) : `${g ?? ""}${k}`; return s === "" ? null : Math.min(999_999_999_999, Number(s)); });
  return (
    <Sheet title={t("pay")} close={() => close(false)} foot={<Btn kind="main big" disabled={!enough || !lines.value.length} run={finish}>{how === "cash" && got === null ? t("pay_exact") : t("finish")}</Btn>}>
      <div class="due"><span>{t("total")}</span><strong>{rupiah(total)}</strong></div>
      <Pick label={t("payments")} value={how} set={setHow} icons={{ cash: Banknote, qris: QrCode, transfer: Landmark }} options={[["cash", t("cash")], ["qris", t("qris")], ["transfer", t("transfer")]]} />
      {how === "cash" ? (
        <>
          <Field label={t("received")}><Num class="huge" value={got} placeholder={plain(total)} on={setGot} money auto={!touch} inputMode={touch ? "none" : "numeric"} onKeyDown={(e) => { if (e.key === "Enter" && enough) (e.currentTarget.closest("dialog")!.querySelector("footer .main") as HTMLButtonElement).click(); }} /></Field>
          <div class={`change ${enough ? "" : "less"}`}><span>{enough ? t("change") : t("short")}</span><strong>{rupiah(Math.abs(paid - total))}</strong></div>
          <div class="quick"><button type="button" aria-pressed={got === null} onClick={() => setGot(null)}>{t("exact")}</button>{quick.map((n) => <button type="button" key={n} aria-pressed={got === n} onClick={() => setGot(n)}>{plain(n)}</button>)}</div>
          {touch && <div class="pad">{["1", "2", "3", "4", "5", "6", "7", "8", "9", "000", "0", "back"].map((k) => <button type="button" key={k} aria-label={k === "back" ? t("remove") : k} onClick={() => key(k)}>{k === "back" ? <Delete size={24} /> : k}</button>)}</div>}
        </>
      ) : <p class="note">{t("manual_pay")}</p>}
      {noting ? <Field label={t("note")} hint={t("optional")}><input value={note} autofocus maxLength={200} onInput={(e) => setNote(e.currentTarget.value)} /></Field>
        : <button type="button" class="chip self" onClick={() => setNoting(true)}><SquarePen size={16} />{t("note")}</button>}
      <p class="words">{inWords(total, lang.value)}</p>
    </Sheet>
  );
}
