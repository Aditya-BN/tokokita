import { useEffect, useState } from "preact/hooks";
import qrcode from "qrcode-generator";
import { Download, LockKeyhole, Moon, Printer, ScrollText, Sheet as SheetIcon, Sparkles, Store, Sun, SunMoon, Users, Wallet } from "lucide-preact";
import { plain, rupiah } from "../shared/money";
import type { Role, Settings, Shift } from "../shared/types";
import { Backup } from "./backup";
import { lang, setLang, t } from "./i18n";
import { canBle, canSerial, connected, connectPrinter, directPrint, printer, setPrinter } from "./printer";
import { api, ApiError, codes, explain, hasSession, isOwner, lock, phase, settings, store, toast, user } from "./store";
import { Btn, Check, Confirm, copyText, Field, fmtTime, Num, Pick, Row, setTheme, Sheet, theme } from "./ui";
import { ai, disableAi, enableAi, MODEL_MB, progress, refs } from "./vision";

type Part = "drawer" | "shop" | "people" | "sheets" | "printer" | "log" | "backup" | "ai";
let install: any = null;
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); install = e; });

export function More() {
  const [part, setPart] = useState<Part | null>(null), [look, setLook] = useState(theme()), net = hasSession.value, own = net && isOwner.value;
  const ios = /iPhone|iPad/.test(navigator.userAgent), standalone = matchMedia("(display-mode: standalone)").matches;
  return (
    <div class="page narrow">
      <div class="me"><i class="disc">{(user.value?.name ?? "?")[0].toUpperCase()}</i><div><b>{user.value?.name}</b><small>{isOwner.value ? t("owner") : t("cashier")}, {settings.value.store_name}</small></div>
        <button class="btn" type="button" onClick={() => lock()}><LockKeyhole size={18} />{t("lock_now")}</button></div>
      {!net && <p class="note">{t("need_online")}</p>}
      {net && <section class="group"><h2>{t("g_shop")}</h2><ul class="menu">
        <Row icon={Wallet} title={t("drawer")} text={t("d_drawer")} on={() => setPart("drawer")} />
        {own && <><Row icon={Store} title={t("shop")} text={t("d_shop")} on={() => setPart("shop")} />
        <Row icon={Users} title={t("people")} text={t("d_people")} on={() => setPart("people")} />
        <Row icon={SheetIcon} title={t("sheets")} text={t("d_sheets")} on={() => setPart("sheets")} /></>}</ul></section>}
      <section class="group"><h2>{t("g_device")}</h2><ul class="menu">
        <Row icon={Sparkles} title={t("ai_title")} text={ai.value === "ready" ? t("ai_on", { n: refs.value.length }) : ai.value === "loading" ? `${progress.value}%` : t("ai_off")} on={() => setPart("ai")} />
        <Row icon={Printer} title={t("printer")} text={t("d_printer")} on={() => setPart("printer")} /></ul>
        <Field label={t("theme")}><Pick label={t("theme")} value={look} set={(x) => { setTheme(x); setLook(x); }} icons={{ auto: SunMoon, light: Sun, dark: Moon }} options={[["auto", t("th_auto")], ["light", t("th_light")], ["dark", t("th_dark")]]} /></Field>
        <Field label={t("language")}><Pick label={t("language")} value={lang.value} set={setLang} options={[["id", "Bahasa Indonesia"], ["en", "English"]]} /></Field>
        {!standalone && (install ? <Btn icon={Download} run={async () => { await install.prompt(); }}>{t("install")}</Btn> : ios ? <p class="note">{t("install_ios")}</p> : null)}</section>
      {own && <section class="group"><h2>{t("g_data")}</h2><ul class="menu">
        <Row icon={ScrollText} title={t("log")} text={t("d_log")} on={() => setPart("log")} />
        <Row icon={Download} title={t("backup")} text={t("d_backup")} on={() => setPart("backup")} /></ul></section>}
      {part === "drawer" && <Drawer close={() => setPart(null)} />}
      {part === "printer" && <PrinterForm close={() => setPart(null)} />}
      {part === "shop" && <Shop close={() => setPart(null)} />}
      {part === "people" && <People close={() => setPart(null)} />}
      {part === "sheets" && <Sheets close={() => setPart(null)} />}
      {part === "log" && <Log close={() => setPart(null)} />}
      {part === "backup" && <Backup close={() => setPart(null)} />}
      {part === "ai" && <Recogniser close={() => setPart(null)} />}
    </div>
  );
}

function Recogniser({ close }: { close: () => void }) {
  return (
    <Sheet title={t("ai_title")} close={close} foot={ai.value === "ready" ? <Btn run={disableAi}>{t("turn_off")}</Btn> : <Btn kind="main big" disabled={ai.value === "loading"} run={() => enableAi().catch(() => { throw new ApiError("network", 0); })}>{ai.value === "loading" ? t("ai_loading", { n: progress.value }) : t("turn_on")}</Btn>}>
      <p>{t("ai_text")}</p>
      {ai.value === "ready" ? <p class="note"><Sparkles size={18} />{t("ai_on", { n: refs.value.length })}</p> : <p class="note">{t("ai_offer_size", { mb: MODEL_MB })}</p>}
      <p class="hint">{t("ai_tip")}</p>
    </Sheet>
  );
}

function Drawer({ close }: { close: () => void }) {
  const [s, set] = useState<Shift | null | undefined>(undefined), [n, setN] = useState<number | null>(null), [note, setNote] = useState(""), [mode, setMode] = useState<"in" | "out" | "close">("close"), [done, setDone] = useState<Shift | null>(null);
  useEffect(() => { api<{ shift: Shift | null }>("GET", "/api/shift").then((r) => set(r.shift), (e) => { toast(explain(e), { bad: true }); close(); }); }, []);
  if (s === undefined) return <Sheet title={t("drawer")} close={close}><p class="hint">{t("loading")}</p></Sheet>;
  if (done) { const d = done.counted_cash! - done.expected_cash!; return <Sheet title={t("close_shift")} close={close}><dl class="facts"><dt>{t("expected")}</dt><dd>{rupiah(done.expected_cash!)}</dd><dt>{t("counted")}</dt><dd>{rupiah(done.counted_cash!)}</dd><dt>{t("difference")}</dt><dd class={d < 0 ? "bad" : ""}>{d > 0 ? "+" : ""}{rupiah(d)}</dd></dl></Sheet>; }
  if (!s) return <Sheet title={t("open_shift")} close={close} foot={<Btn kind="main big" disabled={n === null} run={async () => { set((await api<{ shift: Shift }>("POST", "/api/shift/open", { opening_cash: n })).shift); setN(null); toast(t("saved")); }}>{t("open_shift")}</Btn>}><p>{t("drawer_text")}</p><Field label={t("opening_cash")}><Num class="huge" money auto value={n} on={setN} /></Field></Sheet>;
  return (
    <Sheet title={t("drawer")} close={close} foot={<Btn kind="main big" disabled={n === null || (mode !== "close" && (!n || note.trim().length < 2))} run={async () => {
      if (mode === "close") return setDone((await api<{ shift: Shift }>("POST", "/api/shift/close", { counted_cash: n, note })).shift);
      set((await api<{ shift: Shift }>("POST", "/api/shift/cash", { amount: mode === "in" ? n : -n!, note })).shift); setN(null); setNote(""); toast(t("saved"));
    }}>{mode === "close" ? t("close_shift") : t("save")}</Btn>}>
      <dl class="facts"><dt>{t("since", { time: fmtTime(s.opened_at) })}</dt><dd>{rupiah(s.opening_cash)}</dd>{s.cash_sales !== undefined && <><dt>{t("cash_sales")}</dt><dd>{rupiah(s.cash_sales)}</dd><dt>{t("expected")}</dt><dd>{rupiah(s.opening_cash + s.cash_sales + (s.cash_moves ?? 0))}</dd></>}</dl>
      <Pick label={t("drawer")} value={mode} set={(v) => { setMode(v); setN(null); }} options={[["close", t("close_shift")], ["in", t("cash_in")], ["out", t("cash_out")]]} />
      <Field label={mode === "close" ? t("counted") : mode === "in" ? t("cash_in") : t("cash_out")}><Num class="huge" key={mode} money auto value={n} on={setN} /></Field>
      <Field label={t("note")} hint={mode === "close" ? t("optional") : ""}><input value={note} maxLength={200} onInput={(e) => setNote(e.currentTarget.value)} /></Field>
    </Sheet>
  );
}

function PrinterForm({ close }: { close: () => void }) {
  const p = printer.value;
  return (
    <Sheet title={t("printer")} close={close}>
      <p>{t("this_device")}</p>
      <Field label={t("paper")}><Pick label={t("paper")} value={p.paper} set={(paper) => setPrinter({ paper })} options={[[58, "58 mm"], [80, "80 mm"]]} /></Field>
      <Field label={t("p_method")}><Pick label={t("p_method")} value={p.method} set={(method) => setPrinter({ method })} options={[["dialog", t("p_dialog")], ...(canBle ? [["ble", t("p_ble")] as ["ble", string]] : []), ...(canSerial ? [["serial", t("p_serial")] as ["serial", string]] : [])]} /></Field>
      <Check on={p.auto} set={(auto) => setPrinter({ auto })}>{t("auto_print")}</Check>
      {p.method !== "dialog" && <><div class="row"><Btn run={connectPrinter}>{t("connect_printer")}</Btn><Btn run={async () => { await directPrint([{ l: settings.value.store_name, c: true, b: true, big: true }, { l: "", rule: true }, { l: t("test_print"), r: "OK" }]); toast(t("printed")); }}>{t("test_print")}</Btn></div>{connected.value && <p class="note">{t("p_connected", { name: connected.value })}</p>}</>}
    </Sheet>
  );
}

function Shop({ close }: { close: () => void }) {
  const [f, setF] = useState<Settings>(settings.value), put = (x: Partial<Settings>) => setF({ ...f, ...x });
  const [tax, setTax] = useState(String(f.tax_rate / 100));
  return (
    <Sheet title={t("shop")} close={close} foot={<Btn kind="main big" run={async () => {
      const r = await api<{ settings: Settings }>("PUT", "/api/settings", { ...f, tax_rate: Math.round((Number(tax.replace(",", ".")) || 0) * 100) });
      settings.value = r.settings; store("settings", r.settings); toast(t("saved")); close();
    }}>{t("save")}</Btn>}>
      <Field label={t("store_name")}><input value={f.store_name} maxLength={60} onInput={(e) => put({ store_name: e.currentTarget.value })} /></Field>
      <Field label={t("address")}><input value={f.store_address} maxLength={160} onInput={(e) => put({ store_address: e.currentTarget.value })} /></Field>
      <Field label={t("phone")}><input value={f.store_phone} maxLength={40} inputMode="tel" onInput={(e) => put({ store_phone: e.currentTarget.value })} /></Field>
      <Field label={t("footer")}><input value={f.receipt_footer} maxLength={160} onInput={(e) => put({ receipt_footer: e.currentTarget.value })} /></Field>
      <Field label={t("shop_lang")}><Pick label={t("shop_lang")} value={f.lang} set={(l) => put({ lang: l })} options={[["id", "Bahasa Indonesia"], ["en", "English"]]} /></Field>
      <Field label={t("timezone")}><Pick label={t("timezone")} value={f.tz} set={(tz) => put({ tz })} options={[[7, "WIB"], [8, "WITA"], [9, "WIT"]]} /></Field>
      <Field label={t("tax_rate")}><input value={tax} inputMode="decimal" onInput={(e) => setTax(e.currentTarget.value)} /></Field>
      <Check on={f.tax_inclusive} set={(b) => put({ tax_inclusive: b })}>{t("tax_inc")}</Check>
      <Field label={t("disc_cap")}><Num value={f.cashier_discount} on={(v) => put({ cashier_discount: Math.min(100, v ?? 0) })} /></Field>
      <Check on={f.allow_negative} set={(b) => put({ allow_negative: b })}>{t("neg")}</Check>
      <Field label={t("lock_after")}><Pick label={t("lock_after")} value={f.lock_minutes} set={(lock_minutes) => put({ lock_minutes })} options={[[1, "1"], [5, "5"], [15, "15"], [30, "30"]]} /></Field>
    </Sheet>
  );
}

type Device = { id: string; label: string; synced: number; created_at: number; last_used_at: number | null };
type Person = { id: string; name: string; role: Role; active: number; devices: Device[] };
function People({ close }: { close: () => void }) {
  const [d, set] = useState<{ users: Person[]; current: string } | null>(null), [name, setName] = useState(""), [role, setRole] = useState<Role>("cashier"), me = user.value?.id;
  const [inv, setInv] = useState<{ name: string; link: string } | null>(null), [ask, setAsk] = useState<{ title: string; text: string; yes: string; danger?: boolean; run: () => unknown } | null>(null);
  const get = () => api<{ users: Person[]; current: string }>("GET", "/api/people").then(set);
  useEffect(() => { get().catch((e) => { toast(explain(e), { bad: true }); close(); }); }, []);
  const change = (u: Person, to: Role) => setAsk({ title: t(to === "owner" ? "make_owner" : "make_cashier"), text: t(to === "owner" ? "make_owner_q" : "make_cashier_q", { name: u.name }), yes: t(to === "owner" ? "make_owner" : "make_cashier"), danger: to === "cashier", run: async () => { await api("POST", `/api/people/${u.id}/role`, { role: to }); await get(); } });
  if (inv) {
    const q = qrcode(0, "M"); q.addData(inv.link); q.make();
    const n = q.getModuleCount(); let path = "";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
    return <Sheet title={t("invite_title", { name: inv.name })} close={() => { setInv(null); get(); }} foot={<Btn kind="main big" run={async () => { if (navigator.share) { try { await navigator.share({ url: inv.link }); } catch { /* closed */ } } else { await copyText(inv.link); toast(t("copied")); } }}>{"share" in navigator ? t("share") : t("copy")}</Btn>}>
      <p>{t("invite_text")}</p><svg class="qr" viewBox={`-3 -3 ${n + 6} ${n + 6}`} role="img" aria-label="QR"><rect x="-3" y="-3" width={n + 6} height={n + 6} fill="#fff" /><path d={path} fill="#000" /></svg><input readOnly value={inv.link} aria-label={t("invite_title", { name: inv.name })} onFocus={(e) => e.currentTarget.select()} /></Sheet>;
  }
  return (
    <Sheet title={t("people")} close={close} wide>
      {!d ? <p class="hint">{t("loading")}</p> : d.users.map((u) => (
        <section key={u.id} class={`person ${u.active ? "" : "off"}`}>
          <header><h3>{u.name}</h3><small>{t(u.role)}{!u.active && `, ${t("disabled").toLowerCase()}`}</small>
            {!!u.active && <Btn run={async () => setInv({ name: u.name, ...(await api<{ link: string }>("POST", `/api/people/${u.id}/device`)) })}>{t("add_device")}</Btn>}
            {!!u.active && u.id !== me && <button class="btn quiet" type="button" onClick={() => change(u, u.role === "owner" ? "cashier" : "owner")}>{t(u.role === "owner" ? "make_cashier" : "make_owner")}</button>}
            {u.id !== me && <Btn kind="quiet" run={async () => { await api("POST", `/api/people/${u.id}/active`, { active: !u.active }); await get(); }}>{u.active ? t("disable") : t("enable")}</Btn>}</header>
          {u.devices.length ? <ul>{u.devices.map((x) => <li key={x.id}><span>{x.label}<small>{x.id === d.current ? t("this_one") : t("last_used", { time: x.last_used_at ? fmtTime(x.last_used_at) : t("never") })}</small></span>{x.id !== d.current && <button class="btn quiet" type="button" onClick={() => setAsk({ title: t("remove"), text: t("remove_q", { name: x.label }), yes: t("remove"), danger: true, run: async () => { await api("DELETE", `/api/devices/${encodeURIComponent(x.id)}`); await get(); } })}>{t("remove")}</button>}</li>)}</ul> : <p class="hint">{t("no_device")}</p>}
        </section>))}
      <Pick label={t("add_person")} value={role} set={setRole} options={[["cashier", t("cashier")], ["owner", t("owner")]]} />
      {role === "owner" && <p class="note warn">{t("owner_warn")}</p>}
      <form class="join" onSubmit={(e) => e.preventDefault()}><input placeholder={t("name")} aria-label={t("name")} value={name} maxLength={60} onInput={(e) => setName(e.currentTarget.value)} /><Btn kind="main" disabled={!name.trim()} run={async () => { const r = await api<{ link: string }>("POST", "/api/people", { name, role }); setInv({ name, link: r.link }); setName(""); setRole("cashier"); }}>{t(role === "owner" ? "add_owner" : "add_cashier")}</Btn></form>
      <button class="btn quiet" type="button" onClick={() => setAsk({ title: t("new_codes"), text: t("new_codes_q"), yes: t("new_codes"), danger: true, run: async () => { codes.value = (await api<{ codes: string[] }>("POST", "/api/recovery")).codes; phase.value = "codes"; } })}>{t("new_codes")}</button>
      {ask && <Confirm {...ask} close={() => setAsk(null)} />}
    </Sheet>
  );
}

type SheetState = { id: string; title: string; error: string; synced_at: number; waiting: number };
function Sheets({ close }: { close: () => void }) {
  const [s, set] = useState<SheetState | null>(null), [link, setLink] = useState(""), [script, setScript] = useState(""), [ask, setAsk] = useState(false);
  useEffect(() => { let on = true; const get = () => api<SheetState>("GET", "/api/sheet").then((x) => on && set(x), () => {}); get(); const i = setInterval(get, 4000); return () => { on = false; clearInterval(i); }; }, []);
  return (
    <Sheet title={t("sheets")} close={close}>
      <p>{t("sheets_text")}</p>
      {!s ? <p class="hint">{t("loading")}</p> : s.id ? <>
        <p><b>{s.title}</b></p>
        {s.error ? <p class="note warn">{explain(new ApiError(s.error, 0))}</p> : <p class="note">{s.synced_at ? t("s_ok", { time: fmtTime(s.synced_at) }) : t("loading")}{s.waiting > 0 && `, ${t("s_wait", { n: plain(s.waiting) })}`}</p>}
        <div class="row"><a class="btn main" href={`https://docs.google.com/spreadsheets/d/${s.id}`} target="_blank" rel="noopener noreferrer">{t("open_sheet")}</a><button class="btn" type="button" onClick={() => setAsk(true)}>{t("rebuild")}</button><Btn kind="quiet" run={async () => set(await api("DELETE", "/api/sheet"))}>{t("disconnect")}</Btn></div>
      </> : <>
        <p>{t("s_intro")}</p>
        <ol class="steps">
          <li>{t("s_1")}</li>
          <li>{t("s_2")}
            {script && <textarea readOnly rows={5} value={script} aria-label="Apps Script" onFocus={(e) => e.currentTarget.select()} />}
            <Btn run={async () => { const x = script || (await api<{ script: string }>("POST", "/api/sheet/script")).script; setScript(x); try { await copyText(x); toast(t("copied")); } catch { /* the text is on screen to copy by hand */ } }}>{t("s_copy")}</Btn></li>
          <li>{t("s_3")}</li>
          <li>{t("s_4")}</li>
          <li>{t("s_5")}</li>
        </ol>
        <Field label={t("s_link")}><input value={link} inputMode="url" placeholder="https://script.google.com/macros/s/…/exec" onInput={(e) => setLink(e.currentTarget.value)} /></Field>
        <Btn kind="main big" disabled={link.trim().length < 20} run={async () => { set(await api("POST", "/api/sheet", { link: link.trim() })); toast(t("saved")); }}>{t("connect")}</Btn>
      </>}
      {ask && <Confirm title={t("rebuild")} text={t("rebuild_q")} yes={t("rebuild")} run={async () => set(await api("POST", "/api/sheet/rebuild"))} close={() => setAsk(false)} />}
    </Sheet>
  );
}

function Log({ close }: { close: () => void }) {
  type E = { id: number; at: number; user_name: string; action: string; detail: string };
  const [rows, set] = useState<E[]>([]), [more, setMore] = useState(true);
  const get = async (b = 0) => { const { entries } = await api<{ entries: E[] }>("GET", `/api/audit?before=${b}`); set((r) => [...(b ? r : []), ...entries]); setMore(entries.length === 60); };
  useEffect(() => { get().catch(() => {}); }, []);
  return <Sheet title={t("log")} close={close} wide><ul class="moves">{rows.map((e) => <li key={e.id}><div><b>{e.action}</b> {e.detail}<small>{fmtTime(e.at)}, {e.user_name}</small></div></li>)}</ul>{more && rows.length > 0 && <Btn run={() => get(rows[rows.length - 1].id)}>{t("load_more")}</Btn>}</Sheet>;
}
