import { useState } from "preact/hooks";
import { Camera as CameraIcon, ReceiptText, TriangleAlert } from "lucide-preact";
import { plain, rupiah } from "../shared/money";
import { Camera } from "./camera";
import { t } from "./i18n";
import { ApiError, api, oops, products, refreshProducts, toast } from "./store";
import { Btn, Empty, Field, Num, Sheet } from "./ui";
import { toJpeg } from "./vision";

type Read = { name: string; qty: number | null; unit: string; price: number | null; sure: boolean };
type Line = { use: boolean; read: Read; to: number | "new"; name: string; qty: number | null; pack: number | null; cost: number | null; sell: number | null; ok: boolean };

const words = (s: string) => s.toLowerCase().replace(/(\d)\s*(ml|gr?|kg|l|ltr|liter)\b/g, "$1$2").replace(/(\d)gr\b/g, "$1g").replace(/\bisi\s*\d+/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 1);
/** Shared words, with longer and size words counting more. Good enough to suggest; the owner confirms. */
function closest(name: string): number | null {
  const a = new Set(words(name));
  let best: number | null = null, top = 0.55;
  for (const p of products.value) {
    if (p.archived || !p.track_stock) continue;
    const b = new Set(words(p.name)); let same = 0, all = 0;
    for (const w of new Set([...a, ...b])) { const k = /\d/.test(w) ? 1.5 : Math.min(2, w.length / 4); all += k; if (a.has(w) && b.has(w)) same += k; }
    if (all && same / all > top) { top = same / all; best = p.id; }
  }
  return best;
}
const LOOSE = /^(pcs?|pc|bh|buah|biji|btl|botol|bks|bungkus|sachet|sct|klg|kaleng|ktk|kotak|kg|kilo|ekor|butir|lbr|lembar|)$/i;

export function Delivery({ close }: { close: () => void }) {
  const [cam, setCam] = useState(false), [busy, setBusy] = useState(false), [lines, setLines] = useState<Line[] | null>(null), [id] = useState(() => crypto.randomUUID());
  const read = async (b: ImageBitmap) => {
    setCam(false); setBusy(true);
    try {
      const r = await api<{ lines: Read[] }>("POST", "/api/read/receipt", { image: await toJpeg(b, { long: 1500, quality: 0.8 }) }, 120_000);
      const taken = new Set<number>();
      setLines(r.lines.map((x) => {
        const hit = closest(x.name), to = hit !== null && !taken.has(hit) ? hit : null; if (to !== null) taken.add(to);
        const inside = Number(/\bisi\s*(\d+)/i.exec(x.name)?.[1] ?? /\b(\d+)\s*(?:pcs|bks|btl)\s*\//i.exec(x.name)?.[1] ?? 0);
        const pack = LOOSE.test(x.unit) ? 1 : inside || null;
        return { use: true, read: x, to: to ?? "new", name: x.name.replace(/\s*\(?\bisi\s*\d+\)?/i, "").trim(), qty: x.qty !== null && Number.isInteger(x.qty) && x.qty > 0 ? x.qty : null, pack, cost: x.price === null ? null : Math.round(x.price), sell: null, ok: x.sure };
      }));
    } finally { setBusy(false); }
  };
  const put = (i: number, x: Partial<Line>) => setLines((ls) => ls!.map((l, k) => (k === i ? { ...l, ...x } : l)));
  const using = lines?.filter((l) => l.use) ?? [];
  const save = async () => {
    const seen = new Set<number>();
    for (const l of using) {
      if (!l.qty || !l.pack || l.cost === null) throw new ApiError("line_missing", 0, { name: l.read.name });
      if (l.to === "new") { if (l.sell === null) throw new ApiError("need_sell", 0, { name: l.name }); continue; }
      if (seen.has(l.to)) throw new ApiError("same_twice", 0, { name: products.value.find((p) => p.id === l.to)?.name });
      seen.add(l.to);
    }
    await api("POST", "/api/stock/delivery", { id, note: "", lines: using.map((l) => {
      const base = { qty: l.qty! * l.pack!, cost: Math.round(l.cost! / l.pack!) };
      return l.to === "new" ? { ...base, product_id: null, name: l.name, category: "", barcode: "", price: l.sell } : { ...base, product_id: l.to };
    }) });
    await refreshProducts(); toast(t("delivery_done", { n: using.length })); close();
  };
  const options = products.value.filter((p) => !p.archived && p.track_stock).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Sheet title={t("delivery")} wide close={close} foot={lines && lines.length > 0 && <Btn kind="main big" disabled={!using.length} run={save}>{t("delivery_save", { n: using.length })}</Btn>}>
      {busy ? <div class="empty"><i class="spin" /><b>{t("delivery_reading")}</b><p>{t("delivery_wait")}</p></div>
        : !lines ? <Empty icon={ReceiptText} title={t("delivery")} text={t("delivery_text")}><button class="btn main" type="button" onClick={() => setCam(true)}><CameraIcon size={20} />{t("take_photo")}</button></Empty>
        : !lines.length ? <Empty icon={ReceiptText} title={t("delivery_none")}><button class="btn main" type="button" onClick={() => setCam(true)}><CameraIcon size={20} />{t("retry")}</button></Empty>
        : <><p class="note">{t("delivery_check")}</p><ol class="delivery">{lines.map((l, i) => {
            const unit = l.read.unit || "pcs", packed = !LOOSE.test(l.read.unit);
            return <li key={i} class={l.use ? "" : "skip"}>
              <header><div><b>{l.read.name}</b><small>{l.read.qty === null ? "?" : l.read.qty} {unit}, {l.read.price === null ? "?" : rupiah(l.read.price)}</small></div>{!l.ok && l.use && <span class="tag"><TriangleAlert size={14} />{t("check_line")}</span>}<button type="button" class="chip" onClick={() => put(i, { use: !l.use })}>{t(l.use ? "skip_line" : "use_line")}</button></header>
              {l.use && <div class="fields">
                <Field label={t("match_to")}><select value={String(l.to)} onChange={(e) => put(i, { to: e.currentTarget.value === "new" ? "new" : Number(e.currentTarget.value) })}><option value="new">+ {t("new_product")}</option>{options.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
                {l.to === "new" && <div class="two"><Field label={t("name")}><input value={l.name} maxLength={120} onInput={(e) => put(i, { name: e.currentTarget.value })} /></Field><Field label={t("sell_price")}><Num money value={l.sell} on={(sell) => put(i, { sell })} /></Field></div>}
                <div class="two"><Field label={`${t("qty")} (${unit})`}><Num value={l.qty} on={(qty) => put(i, { qty })} /></Field><Field label={t("unit_cost", { unit })}><Num money value={l.cost} on={(cost) => put(i, { cost })} /></Field></div>
                {packed && <Field label={t("per_pack", { unit })}><Num value={l.pack} placeholder="24" on={(pack) => put(i, { pack })} /></Field>}
                {packed && l.qty && l.pack && l.cost !== null ? <p class="hint">{t("pack_result", { n: plain(l.qty * l.pack), cost: rupiah(l.cost / l.pack) })}</p> : null}
              </div>}
            </li>; })}</ol></>}
      {cam && <Camera mode="photo" paper title={t("delivery")} onPhoto={(b) => { read(b).catch(oops); }} close={() => setCam(false)} />}
    </Sheet>
  );
}
