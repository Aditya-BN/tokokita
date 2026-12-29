import type { ComponentChildren, JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { ChevronRight, X } from "lucide-preact";
import { plain } from "../shared/money";
import { lang, t } from "./i18n";
import { load, oops, settings, store, toasts } from "./store";

type IconType = (p: { size?: number }) => JSX.Element;
/** Button that waits for its own work and shows what went wrong. */
export function Btn({ run, children, kind = "", icon: I, ...rest }: { run: () => unknown; kind?: string; icon?: any; children?: ComponentChildren } & Omit<JSX.IntrinsicElements["button"], "icon">) {
  const [busy, set] = useState(false);
  return (
    <button type="button" {...rest} class={`btn ${kind}`} disabled={busy || !!rest.disabled} aria-busy={busy}
      onClick={async () => { set(true); try { await run(); } catch (e) { oops(e); } finally { set(false); } }}>
      {I && <I size={20} />}{children}
    </button>
  );
}

export function Sheet({ title, close, children, wide, foot, plainHead }: { title: string; close?: () => void; children: ComponentChildren; wide?: boolean; foot?: ComponentChildren; plainHead?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); d.querySelector<HTMLElement>("[data-f]")?.focus(); return () => d.close(); }, []);
  return (
    <dialog ref={ref} class={`sheet ${wide ? "wide" : ""}`} aria-label={title}
      onCancel={(e) => { e.preventDefault(); close?.(); }} onClick={(e) => { if (e.target === ref.current) close?.(); }}>
      <div class="sheet-in">
        <header class={plainHead ? "bare" : ""}><h2>{title}</h2>{close && <button class="round" type="button" aria-label={t("close")} onClick={close}><X size={22} /></button>}</header>
        <div class="sheet-body">{children}</div>
        {foot && <footer>{foot}</footer>}
      </div>
    </dialog>
  );
}
export function Confirm({ title, text, yes, run, close, danger }: { title: string; text: string; yes: string; run: () => unknown; close: () => void; danger?: boolean }) {
  return <Sheet title={title} close={close} foot={<><button class="btn" type="button" onClick={close}>{t("cancel")}</button><Btn kind={`grow ${danger ? "danger" : "main"}`} run={async () => { await run(); close(); }}>{yes}</Btn></>}><p>{text}</p></Sheet>;
}
export const Empty = ({ icon: I, title, text, children }: { icon?: any; title: string; text?: string; children?: ComponentChildren }) => (
  <div class="empty">{I && <i class="disc"><I size={28} /></i>}<b>{title}</b>{text && <p>{text}</p>}{children}</div>
);

export function Field({ label, hint, children }: { label: string; hint?: string; children: ComponentChildren }) {
  return <label class="field"><span>{label}{hint && <small> {hint}</small>}</span>{children}</label>;
}
/** Rupiah and counts: shows thousands separators while typing, hands back a whole number. */
export function Num({ value, on, money, auto, ...rest }: { value: number | null; on: (n: number | null) => void; money?: boolean; auto?: boolean; class?: string; placeholder?: string; inputMode?: "none" | "numeric"; onKeyDown?: (e: KeyboardEvent & { currentTarget: HTMLInputElement }) => void }) {
  const input = (
    <input {...rest} inputMode={rest.inputMode ?? "numeric"} autocomplete="off" value={value === null ? "" : plain(value)} ref={(el) => { if (auto && el && !el.dataset.f) { el.dataset.f = "1"; el.focus(); el.select(); } }}
      onInput={(e) => { const el = e.currentTarget, d = el.value.replace(/\D/g, "").slice(0, 12); const n = d === "" ? null : Number(d); el.value = n === null ? "" : plain(n); on(n); }} />
  );
  return money ? <div class="money"><span>Rp</span>{input}</div> : input;
}
export const Check = ({ on, set, children }: { on: boolean; set: (b: boolean) => void; children: ComponentChildren }) => (
  <label class="check"><span>{children}</span><input type="checkbox" role="switch" checked={on} onChange={(e) => set(e.currentTarget.checked)} /></label>
);
export function Pick<T extends string | number>({ value, set, options, label, icons }: { value: T; set: (v: T) => void; options: [T, string][]; label: string; icons?: Record<string, any> }) {
  return <div class={`pick ${icons ? "tall" : ""}`} role="group" aria-label={label}>{options.map(([v, text]) => { const I = icons?.[String(v)]; return <button type="button" key={v} aria-pressed={v === value} onClick={() => set(v)}>{I && <I size={22} />}{text}</button>; })}</div>;
}
export const Row = ({ icon: I, title, text, on, end }: { icon?: IconType | any; title: string; text?: string; on?: () => void; end?: ComponentChildren }) => (
  <li><button type="button" class="entry" onClick={on}>{I && <i class="disc small"><I size={20} /></i>}<span><b>{title}</b>{text && <small>{text}</small>}</span>{end ?? <ChevronRight size={20} />}</button></li>
);
export const Toasts = () => (
  <div class="toasts" role="status" popover="manual" ref={(el) => { if (!el) return; try { el.hidePopover(); if (toasts.value.length) el.showPopover(); } catch { /* older browsers show it in place */ } }}>
    {toasts.value.map((x) => <div key={x.id} class={x.bad ? "bad" : ""}><span>{x.text}</span>{x.action && <button type="button" onClick={() => { toasts.value = toasts.value.filter((y) => y !== x); x.action!.run(); }}>{x.action.label}</button>}</div>)}
  </div>
);

/** Photo, or the first letters on a colour that stays the same for each category. */
export function Thumb({ p, big }: { p: { name: string; category: string; photo: string | null }; big?: boolean }) {
  const [gone, setGone] = useState("");
  let h = 0; for (const c of p.category || p.name) h = (h * 31 + c.charCodeAt(0)) % 6;
  if (p.photo && gone !== p.photo) return <img class={`thumb ${big ? "big" : ""}`} src={`/photo/${p.photo}`} alt="" loading="lazy" decoding="async" onError={() => setGone(p.photo!)} />;
  return <i class={`thumb t${h} ${big ? "big" : ""}`} aria-hidden="true">{p.name.replace(/[^\p{L}\p{N} ]/gu, "").split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?"}</i>;
}

// ---- look ----
export type Theme = "auto" | "light" | "dark";
export function setTheme(x: Theme) { store("theme", x); paint(); }
export const theme = () => load<Theme>("theme", "auto");
export function paint() {
  const x = theme(), dark = x === "dark" || (x === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#121214" : "#f3f6f4");
}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paint);

// Shop time, whatever the device's own clock zone is.
export const shopDate = (ms: number) => new Date(ms + settings.value.tz * 3600_000);
export const fmtTime = (ms: number, withDate = true, l = lang.value) =>
  shopDate(ms).toLocaleString(l === "id" ? "id-ID" : "en-GB", { timeZone: "UTC", ...(withDate ? { day: "numeric", month: "short", year: "numeric" } : {}), hour: "2-digit", minute: "2-digit" });
export function dayStart(offset = 0) {
  const off = settings.value.tz * 3600_000, d = 86400_000;
  return Math.floor((Date.now() + off) / d + offset) * d - off;
}
export type Range = "today" | "yesterday" | "days7" | "days30" | "month";
export function range(r: Range): [number, number] {
  const end = dayStart(1);
  if (r === "today") return [dayStart(), end];
  if (r === "yesterday") return [dayStart(-1), dayStart()];
  if (r === "days7") return [dayStart(-6), end];
  if (r === "days30") return [dayStart(-29), end];
  return [dayStart(1 - shopDate(Date.now()).getUTCDate()), end];
}
export async function saveFile(name: string, text: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
export async function copyText(s: string) { await navigator.clipboard.writeText(s); }
