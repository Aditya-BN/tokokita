import { useEffect, useState } from "preact/hooks";
import { Camera as CameraIcon, Download, FileSpreadsheet, History as HistoryIcon, MoreHorizontal, PackagePlus, Plus, ReceiptText, ScanLine, Search, Sparkles, X } from "lucide-preact";
import { plain, rupiah } from "../shared/money";
import type { Move, Product } from "../shared/types";
import { barcodes, Camera } from "./camera";
import { HEAD, readProducts, toCsv, type ImportRow } from "./csv";
import { Delivery } from "./delivery";
import { t, type Key } from "./i18n";
import { ApiError, api, explain, hasSession, isOwner, products, refreshProducts, toast } from "./store";
import { Btn, Check, Confirm, Empty, Field, fmtTime, Num, Pick, Row, saveFile, Sheet, Thumb } from "./ui";
import { savePhoto, toJpeg } from "./vision";
import { signal } from "@preact/signals";

export const stockCamera = signal(false);
type Tab = "edit" | "stock" | "moves";

export function Stock() {
  const [q, setQ] = useState(""), [show, setShow] = useState<"all" | "low" | "archived">("all");
  const [edit, setEdit] = useState<{ product?: Product; barcode?: string; tab?: Tab } | null>(null), [part, setPart] = useState<"menu" | "import" | "log" | "delivery" | null>(null);
  const own = isOwner.value && hasSession.value, n = q.trim().toLowerCase();
  const isLow = (p: Product) => !p.archived && !!p.track_stock && p.stock <= p.min_stock;
  const list = products.value.filter((p) => (show === "archived" ? p.archived : !p.archived) && (show !== "low" || isLow(p)) && (!n || p.name.toLowerCase().includes(n) || p.barcode.includes(n)));
  const low = products.value.filter(isLow).length;
  const found = (p: Product) => { stockCamera.value = false; if (own) setEdit({ product: p, tab: p.track_stock ? "stock" : "edit" }); else setQ(p.name); return true; };
  return (
    <div class="page">
      <div class="bar"><h1>{t("stock")}</h1>{own && <div class="row">
        <button class="btn" type="button" onClick={() => setPart("delivery")}><ReceiptText size={20} />{t("delivery_short")}</button>
        <button class="btn main" type="button" onClick={() => setEdit({})}><Plus size={20} /><span class="wide-text">{t("add_product")}</span><span class="only-phone">{t("item_short")}</span></button>
        <button class="round line" type="button" aria-label={t("more")} onClick={() => setPart("menu")}><MoreHorizontal size={22} /></button></div>}</div>
      <div class="find">
        <div class="search"><Search size={20} /><input type="search" placeholder={t("search")} aria-label={t("search")} value={q} onInput={(e) => setQ(e.currentTarget.value)} /></div>
        <button class="btn wide-only" type="button" onClick={() => (stockCamera.value = true)}><ScanLine size={20} />{t("scan")}</button>
      </div>
      <Pick label={t("stock")} value={show} set={setShow} options={[["all", t("all")], ["low", low ? `${t("low_only")} (${low})` : t("low_only")], ...(own ? [["archived", t("archived")] as ["archived", string]] : [])]} />
      {!list.length ? <Empty icon={PackagePlus} title={products.value.length && q ? t("none_found", { q }) : t("empty_products")} /> : (
        <ul class="goods">{list.slice(0, 400).map((p) => (
          <li key={p.id}><button type="button" class="cell" disabled={!own} onClick={() => setEdit({ product: p })}>
            <Thumb p={p} /><span class="who"><b>{p.name}</b><small>{rupiah(p.price)}{own && p.cost ? <span class="wide-text">, {t("cost").toLowerCase()} {plain(p.cost)}</span> : null}</small></span>
            <span class="wide-only cat">{p.category}</span>
            <span class="amt">{!p.track_stock ? <small>{t("untracked")}</small> : <><b class={p.stock <= 0 ? "bad" : ""}>{plain(p.stock)}</b>{isLow(p) && <span class={`tag ${p.stock <= 0 ? "red" : ""}`}>{p.stock <= 0 ? t("out") : t("low")}</span>}</>}</span></button></li>))}</ul>)}
      {edit && <ProductForm {...edit} close={() => setEdit(null)} />}
      {part === "menu" && <Sheet title={t("stock")} close={() => setPart(null)}><ul class="menu">
        <Row icon={ReceiptText} title={t("delivery")} on={() => setPart("delivery")} /><Row icon={HistoryIcon} title={t("moves")} on={() => setPart("log")} /><Row icon={FileSpreadsheet} title={t("import")} on={() => setPart("import")} />
        <Row icon={Download} title={t("export")} on={() => { saveFile("nota-stok.csv", toCsv([HEAD, ...products.value.filter((p) => !p.archived).map((p) => [p.name, p.barcode, p.category, p.price, p.cost ?? 0, p.stock, p.min_stock])]), "text/csv"); setPart(null); }} /></ul></Sheet>}
      {part === "import" && <Import close={() => setPart(null)} />}
      {part === "delivery" && <Delivery close={() => setPart(null)} />}
      {part === "log" && <Sheet title={t("moves")} close={() => setPart(null)} wide><Moves /></Sheet>}
      {stockCamera.value && <Camera mode="find" title={t("stock")} close={() => (stockCamera.value = false)} onProduct={found} onCode={(c) => {
        const p = products.value.find((x) => !x.archived && x.barcode === c);
        if (p) return found(p);
        stockCamera.value = false; if (own) setEdit({ barcode: c }); else toast(t("unknown_code", { code: c }), { bad: true }); return true; }} />}
    </div>
  );
}

function Moves({ id }: { id?: number }) {
  const [rows, set] = useState<Move[] | null>(null), [more, setMore] = useState(true);
  const get = async (before = 0) => {
    const { moves } = await api<{ moves: Move[] }>("GET", `/api/stock/moves?product=${id ?? 0}&before=${before}`);
    set((r) => [...(before ? r ?? [] : []), ...moves]); setMore(moves.length === 50);
  };
  useEffect(() => { get().catch(() => set([])); }, [id]);
  if (!rows) return <p class="hint">{t("loading")}</p>;
  if (!rows.length) return <Empty icon={HistoryIcon} title={t("no_moves")} />;
  return <><ul class="moves">{rows.map((m) => (
    <li key={m.id}><div><b>{id ? t(`t_${m.type}` as Key) : m.product}</b><small>{!id && `${t(`t_${m.type}` as Key)}, `}{fmtTime(m.created_at)}, {m.user_name}{m.note && ` (${m.note})`}</small></div><span class={m.qty < 0 ? "minus" : "plus"}>{m.qty > 0 ? "+" : ""}{plain(m.qty)}</span><span class="bal"><small>{t("balance")}</small> {plain(m.balance)}</span></li>))}</ul>
    {more && <Btn run={() => get(rows[rows.length - 1].id)}>{t("load_more")}</Btn>}</>;
}

export function ProductForm({ product, barcode = "", photo = false, tab: first = "edit", close }: { product?: Product; barcode?: string; photo?: boolean; tab?: Tab; close: () => void }) {
  const [f, setF] = useState({ name: product?.name ?? "", barcode: product?.barcode ?? barcode, category: product?.category ?? "", price: product?.price ?? null as number | null, cost: product?.cost ?? null as number | null, min_stock: product?.min_stock ?? 0 as number | null, track_stock: product ? !!product.track_stock : true, stock: null as number | null });
  const [cam, setCam] = useState<"code" | "photo" | null>(null), [ask, setAsk] = useState(false), [tab, setTab] = useState<Tab>(first);
  const [shots, setShots] = useState<{ bmp: ImageBitmap; url: string }[]>([]), [reading, setReading] = useState<"" | "busy" | "ok">("");
  useEffect(() => { if (photo) setCam("photo"); }, []); // after the form is up, so the camera lands on top of it
  const put = (x: Partial<typeof f>) => setF((o) => ({ ...o, ...x }));
  const took = async (bmp: ImageBitmap) => {
    setCam(null);
    if (product) { await savePhoto(product.id, bmp); await refreshProducts(); bump(); return; }
    const url = `data:image/jpeg;base64,${await toJpeg(bmp, { square: 320 })}`, isFirst = !shots.length;
    setShots((s) => [...s, { bmp, url }]);
    // The barcode comes from the real decoder only. A model may invent digits.
    barcodes().then((d) => d.detect(bmp)).then((r) => { if (r[0]?.rawValue) setF((o) => (o.barcode ? o : { ...o, barcode: r[0].rawValue })); }).catch(() => {});
    if (!isFirst) return;
    setReading("busy");
    try {
      const r = await api<{ name: string; category: string }>("POST", "/api/read/product", { image: await toJpeg(bmp, { long: 900 }) }, 100_000);
      setF((o) => ({ ...o, name: o.name || r.name, category: o.category || r.category })); setReading(r.name ? "ok" : "");
    } catch (e) { setReading(""); toast(explain(e), { bad: true }); }
  };
  const [stamp, setStamp] = useState(0), bump = () => setStamp((x) => x + 1);
  const send = async (archived: boolean) => {
    if (!f.name.trim()) throw new ApiError("invalid", 0, { field: t("name") });
    if (f.price === null) throw new ApiError("invalid", 0, { field: t("sell_price") });
    if (!product && f.track_stock && f.stock === null) throw new ApiError("invalid", 0, { field: t("opening") });
    const data = { ...f, cost: f.cost ?? 0, min_stock: f.min_stock ?? 0, stock: f.stock ?? 0, archived };
    if (product) await api("PUT", `/api/products/${product.id}`, data);
    else { const { id } = await api<{ id: number }>("POST", "/api/products", data); try { for (const s of shots) await savePhoto(id, s.bmp); } catch (e) { toast(explain(e), { bad: true }); } }
    await refreshProducts(); toast(t("saved")); close();
  };
  const cats = [...new Set(products.value.map((p) => p.category).filter(Boolean))];
  return (
    <Sheet title={product ? product.name : t("add_product")} close={close} foot={tab === "edit" && <>
      {product && (product.archived ? <Btn run={() => send(false)}>{t("restore")}</Btn> : <button class="btn" type="button" onClick={() => setAsk(true)}>{t("archive")}</button>)}
      <Btn kind="main grow" run={() => send(!!product?.archived)}>{t("save")}</Btn></>}>
      {product && <Pick label={product.name} value={tab} set={setTab} options={[["edit", t("details")], ...(product.track_stock ? [["stock", t("change_stock")] as ["stock", string]] : []), ["moves", t("history")]]} />}
      {tab === "edit" && <>
        {product ? <Photos key={stamp} product={product} add={() => setCam("photo")} /> : <div class="photos">{shots.map((s) => <span key={s.url} class="shot"><img src={s.url} alt="" /><button type="button" aria-label={t("remove")} onClick={() => setShots((x) => x.filter((y) => y !== s))}><X size={16} /></button></span>)}<button type="button" class={`addshot ${shots.length ? "" : "full"}`} onClick={() => setCam("photo")}><CameraIcon size={24} /><span>{t(shots.length ? "add_photo" : "take_photo")}</span>{!shots.length && <small>{t("start_photo_t")}</small>}</button></div>}
        {reading && <p class={`note ${reading === "busy" ? "busy" : ""}`}><Sparkles size={18} />{t(reading === "busy" ? "reading" : "read_ok")}</p>}
        <Field label={t("name")}><input value={f.name} maxLength={120} onInput={(e) => put({ name: e.currentTarget.value })} /></Field>
        <div class="two"><Field label={t("sell_price")}><Num money value={f.price} on={(v) => put({ price: v })} /></Field><Field label={t("cost")}><Num money value={f.cost} on={(v) => put({ cost: v })} /></Field></div>
        {f.track_stock && <div class="two">{!product && <Field label={t("opening")}><Num value={f.stock} on={(v) => put({ stock: v })} /></Field>}<Field label={t("min")}><Num value={f.min_stock} on={(v) => put({ min_stock: v })} /></Field></div>}
        <Field label={t("barcode")} hint={t("optional")}><div class="join"><input value={f.barcode} maxLength={64} onInput={(e) => put({ barcode: e.currentTarget.value.trim() })} /><button class="btn" type="button" aria-label={t("scan")} onClick={() => setCam("code")}><ScanLine size={20} /></button></div></Field>
        <Field label={t("category")} hint={t("optional")}><input list="cats" value={f.category} maxLength={60} onInput={(e) => put({ category: e.currentTarget.value })} /><datalist id="cats">{cats.map((c) => <option key={c} value={c} />)}</datalist></Field>
        <Check on={f.track_stock} set={(b) => put({ track_stock: b })}>{t("track")}</Check>
      </>}
      {tab === "stock" && product && <StockForm product={products.value.find((p) => p.id === product.id) ?? product} />}
      {tab === "moves" && product && <Moves id={product.id} />}
      {cam === "code" && <Camera mode="code" close={() => setCam(null)} onCode={(c) => { put({ barcode: c }); setCam(null); return true; }} />}
      {cam === "photo" && <Camera mode="photo" title={t("take_photo")} close={() => setCam(null)} onPhoto={(b) => { took(b).catch((e) => toast(explain(e), { bad: true })); }} />}
      {ask && product && <Confirm title={t("archive")} text={t("archive_q", { name: product.name })} yes={t("archive")} danger run={() => send(true)} close={() => setAsk(false)} />}
    </Sheet>
  );
}

function Photos({ product, add }: { product: Product; add: () => void }) {
  const [list, set] = useState<{ key: string }[] | null>(null), [gone, setGone] = useState<string | null>(null);
  const get = () => api<{ photos: { key: string }[] }>("GET", `/api/products/${product.id}/photos`).then((r) => set(r.photos));
  useEffect(() => { get().catch(() => set([])); }, []);
  return <>
    <div class="photos">{list?.map((p) => <span key={p.key} class="shot"><img src={`/photo/${p.key}`} alt="" /><button type="button" aria-label={t("remove")} onClick={() => setGone(p.key)}><X size={16} /></button></span>)}
      {(list?.length ?? 0) < 6 && <button type="button" class={`addshot ${list?.length ? "" : "full"}`} onClick={add}><CameraIcon size={24} /><span>{t("add_photo")}</span>{!list?.length && <small>{t("photo_text")}</small>}</button>}</div>
    {!!list?.length && list.length < 4 && <p class="hint">{t("ai_tip")}</p>}
    {gone && <Confirm title={t("photos")} text={t("remove_photo_q")} yes={t("remove")} danger run={async () => { await api("DELETE", `/api/photos/${gone}`); await refreshProducts(); await get(); }} close={() => setGone(null)} />}
  </>;
}

function StockForm({ product }: { product: Product }) {
  const [type, setType] = useState<"receive" | "count" | "damaged">("receive"), [qty, setQty] = useState<number | null>(null), [cost, setCost] = useState<number | null>(product.cost ?? 0), [note, setNote] = useState("");
  const after = qty === null ? null : type === "receive" ? product.stock + qty : type === "count" ? qty : product.stock - qty;
  return <>
    <div class="now"><Thumb p={product} /><div><small>{t("stock")}</small><b>{plain(product.stock)}{after !== null && <> <span aria-hidden="true">→</span> <em class={after < 0 ? "bad" : ""}>{plain(after)}</em></>}</b></div></div>
    <Pick label={t("change_stock")} value={type} set={setType} options={[["receive", t("receive")], ["count", t("count")], ["damaged", t("damaged")]]} />
    <Field label={t(`${type}_qty` as Key)}><Num class="huge" key={type} value={qty} on={setQty} auto /></Field>
    {type === "receive" && <Field label={t("new_cost")}><Num money value={cost} on={setCost} /></Field>}
    <Field label={t("note")} hint={t("optional")}><input value={note} maxLength={200} onInput={(e) => setNote(e.currentTarget.value)} /></Field>
    <Btn kind="main big" disabled={qty === null || (type !== "count" && !qty)} run={async () => {
      await api("POST", "/api/stock", { product_id: product.id, type, qty, note, ...(type === "receive" ? { cost: cost ?? 0 } : {}) });
      await refreshProducts(); setQty(null); setNote(""); toast(t("saved"));
    }}>{t("save")}</Btn>
  </>;
}

export function Import({ close }: { close: () => void }) {
  const [data, set] = useState<{ rows: ImportRow[]; errors: string[] } | null>(null);
  return (
    <Sheet title={t("import")} close={close} foot={!!data?.rows.length && <Btn kind="main big" run={async () => {
      let a = 0, u = 0;
      for (let i = 0; i < data.rows.length; i += 200) { const r = await api<{ added: number; updated: number }>("POST", "/api/products/import", { rows: data.rows.slice(i, i + 200) }); a += r.added; u += r.updated; }
      await refreshProducts(); toast(t("import_done", { a, u })); close();
    }}>{t("import_go", { n: data.rows.length })}</Btn>}>
      <p>{t("import_text")}</p>
      <div class="row">
        <label class="btn main file">{t("choose_file")}<input type="file" accept=".csv,text/csv,text/plain" onChange={async (e) => { const f = e.currentTarget.files?.[0]; if (f) set(readProducts(await f.text())); }} /></label>
        <Btn icon={Download} run={() => saveFile("contoh-barang.csv", toCsv([HEAD, ["Kopi susu 200 ml", "8991234567890", "Minuman", 8000, 5500, 24, 6], ["Roti cokelat", "", "Makanan", 6000, 4000, 12, 4]]), "text/csv")}>{t("template")}</Btn>
      </div>
      {data && <>{data.rows.length > 0 && <p class="note"><span><b>{t("import_ready", { n: data.rows.length })}</b> {data.rows.slice(0, 3).map((r) => `${r.name} (${rupiah(r.price)})`).join(", ")}</span></p>}
        {data.errors.length > 0 && <ul class="errors">{data.errors.slice(0, 12).map((x) => <li key={x}>{x}</li>)}</ul>}</>}
    </Sheet>
  );
}
