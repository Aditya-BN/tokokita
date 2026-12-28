import { useEffect, useRef, useState } from "preact/hooks";
import { inWords, plain, rupiah } from "../shared/money";
import type { Payment, Sale } from "../shared/types";
import { t, tr, type Key } from "./i18n";
import { directPrint, printer } from "./printer";
import { copyText, fmtTime, Btn } from "./ui";
import { oops, settings, toast } from "./store";

const payName = (p: Payment, l: "id" | "en") => tr(l, p as Key);

/** One description of a receipt, used for the screen, the print dialog, thermal printers and sharing. */
export type Row = { l: string; r?: string; c?: boolean; b?: boolean; big?: boolean; rule?: boolean };
export function receiptRows(s: Sale): Row[] {
  const g = settings.value, l = g.lang, T = (k: Key) => tr(l, k);
  const rows: Row[] = [{ l: g.store_name, c: true, b: true, big: true }];
  if (g.store_address) rows.push({ l: g.store_address, c: true });
  if (g.store_phone) rows.push({ l: g.store_phone, c: true });
  rows.push({ l: "", rule: true }, { l: T("receipt"), r: s.number || T("pending_no") }, { l: fmtTime(s.created_at, true, l), r: s.user_name });
  if (s.voided_at) rows.push({ l: T("void_mark"), c: true, b: true, big: true });
  rows.push({ l: "", rule: true });
  for (const i of s.items ?? []) rows.push({ l: i.name }, { l: `  ${plain(i.qty)} x ${plain(i.price)}`, r: plain(i.total) });
  rows.push({ l: "", rule: true });
  if (s.discount || (s.tax && !s.tax_inclusive)) rows.push({ l: T("subtotal"), r: plain(s.subtotal) });
  if (s.discount) rows.push({ l: T("discount"), r: `-${plain(s.discount)}` });
  if (s.tax && !s.tax_inclusive) rows.push({ l: `${T("tax")} ${s.tax_rate / 100}%`, r: plain(s.tax) });
  rows.push({ l: T("total"), r: rupiah(s.total), b: true, big: true });
  if (s.tax && s.tax_inclusive) rows.push({ l: `${T("tax_in")} ${s.tax_rate / 100}%`, r: plain(s.tax) });
  rows.push({ l: payName(s.payment, l), r: plain(s.tendered) });
  if (s.payment === "cash") rows.push({ l: T("change"), r: plain(s.change_due) });
  rows.push({ l: `${T("in_words")}: ${inWords(s.total, l)}` });
  if (s.note) rows.push({ l: `${T("note")}: ${s.note}` });
  rows.push({ l: "", rule: true });
  if (g.receipt_footer) rows.push({ l: g.receipt_footer, c: true });
  return rows;
}
export function receiptText(s: Sale) {
  return receiptRows(s).map((r) => (r.rule ? "----------------" : r.r ? `${r.l}: ${r.r}` : r.l)).join("\n");
}

export const Paper = ({ sale, paper }: { sale: Sale; paper: 58 | 80 }) => (
  <div class={`paper p${paper}`}>
    {receiptRows(sale).map((r, i) => r.rule ? <hr key={i} /> : (
      <div key={i} class={`${r.c ? "c" : ""} ${r.b ? "b" : ""} ${r.big ? "big" : ""}`}><span>{r.l}</span>{r.r && <span>{r.r}</span>}</div>
    ))}
  </div>
);

const pageRule = new CSSStyleSheet();
/** The browser's own dialog. The page is cut to the exact receipt length, so roll printers don't feed blank paper. */
function dialogPrint(el: HTMLElement, paper: number) {
  const mm = Math.ceil((el.getBoundingClientRect().height / 96) * 25.4) + 8;
  pageRule.replaceSync(`@page { size: ${paper}mm ${Math.max(mm, paper + 1)}mm; margin: 0 }`);
  if (!document.adoptedStyleSheets.includes(pageRule)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, pageRule];
  // A copy straight under <body>: an open dialog lives in the top layer, which prints unreliably.
  document.querySelector(".print")?.remove();
  const box = document.createElement("div");
  box.className = "print"; box.append(el.cloneNode(true)); document.body.append(box);
  window.print();
}

export function ReceiptView({ sale, auto }: { sale: Sale; auto?: boolean }) {
  const ref = useRef<HTMLDivElement>(null), p = printer.value;
  const [did, set] = useState(false);
  const print = async () => {
    if (p.method === "dialog") dialogPrint(ref.current!.firstElementChild as HTMLElement, p.paper);
    else { await directPrint(receiptRows(sale)); toast(t("printed")); }
  };
  useEffect(() => { if (auto && p.auto && !did) { set(true); setTimeout(() => print().catch(oops), 150); } }, []);
  const share = async () => {
    const text = receiptText(sale);
    if (navigator.share) { try { await navigator.share({ text }); } catch (e) { if ((e as Error).name !== "AbortError") throw e; } }
    else { await copyText(text); toast(t("copied")); }
  };
  return (
    <>
      <div class="paper-wrap" ref={ref}><Paper sale={sale} paper={p.paper} /></div>
      <div class="row"><Btn kind="grow" icon="print" run={print}>{t("print")}</Btn><Btn kind="grow" icon="share" run={share}>{t("share")}</Btn></div>
    </>
  );
}
