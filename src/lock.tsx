import { useEffect, useState } from "preact/hooks";
import { t } from "./i18n";
import { askNow, codes, enroll, explain, hashToken, load, online, opened, phase, queue, settings, toast, unlock } from "./store";
import { Fingerprint, ReceiptText } from "lucide-preact";
import { Btn, copyText, Field, saveFile } from "./ui";

const supported = () => "PublicKeyCredential" in window;
const Front = ({ title, children }: { title: string; children: any }) => (
  <main class="front"><div class="face"><i class="mark"><ReceiptText size={30} /></i><h1>{title}</h1>{!supported() && <p class="note warn">{t("no_passkey")}</p>}{children}</div></main>
);

export function Lock() {
  const [busy, set] = useState(false), [err, setErr] = useState(""), last = load<{ name: string } | null>("last", null);
  const go = async (quiet = false) => {
    if (busy) return;
    set(true); setErr("");
    try { await unlock(); } catch (e) { if (!quiet) setErr(explain(e)); } finally { set(false); }
  };
  // Ask straight away on opening. Some browsers want a tap first; then the button below is the way in.
  useEffect(() => {
    const off = () => { document.removeEventListener("visibilitychange", ask); removeEventListener("focus", ask); };
    // The browser refuses while the window isn't in front, so wait until it is.
    const ask = () => { if (document.visibilityState === "visible" && document.hasFocus()) { off(); go(true); } };
    document.addEventListener("visibilitychange", ask); addEventListener("focus", ask);
    if (askNow) ask();
    return off;
  }, []);
  return (
    <Front title={settings.value.store_name}>
      <p>{online.value ? (last ? t("hello", { name: last.name }) : t("locked_hint")) : t("offline_unlock")}</p>
      <button type="button" class="finger" aria-busy={busy} disabled={busy} onClick={() => go()}><i><Fingerprint size={56} strokeWidth={1.5} /></i><span>{busy ? t("unlocking") : t("unlock")}</span></button>
      {err && <p class="note warn" role="alert">{err}</p>}
      {queue.value.length > 0 && <p class="note">{t("unsent")}: {queue.value.length}</p>}
      <button class="link" type="button" onClick={() => (phase.value = "recover")}>{t("use_code")}</button>
    </Front>
  );
}

export function Setup() {
  const [name, setName] = useState(""), [shop, setShop] = useState(""), h = hashToken();
  if (!h) return <Front title="Nota"><p>{t("setup_need_link")}</p></Front>;
  return (
    <Front title={t("setup_title")}>
      <p>{t("setup_text")}</p>
      <Field label={t("store_name")}><input autofocus value={shop} maxLength={60} onInput={(e) => setShop(e.currentTarget.value)} /></Field>
      <Field label={t("your_name")}><input value={name} maxLength={60} autocomplete="name" onInput={(e) => setName(e.currentTarget.value)} /></Field>
      <Btn kind="main big" icon={Fingerprint} disabled={!name.trim() || !shop.trim()} run={() => enroll("setup", h[2], { name, store: shop })}>{t("create_owner")}</Btn>
    </Front>
  );
}
export function Join() {
  const h = hashToken();
  return <Front title={t("join_plain")}><p>{t("join_text")}</p><Btn kind="main big" icon={Fingerprint} run={() => enroll("invite", h?.[2] ?? "")}>{t("create_owner")}</Btn>
    {load("last", null) && <button class="link" type="button" onClick={() => { history.replaceState(null, "", "/"); phase.value = "locked"; }}>{t("back")}</button>}</Front>;
}
export function Recover() {
  const [code, set] = useState("");
  return <Front title={t("recover_title")}><p>{t("recover_text")}</p>
    <Field label={t("code")}><input value={code} autofocus autocomplete="off" autocapitalize="characters" spellcheck={false} onInput={(e) => set(e.currentTarget.value)} /></Field>
    <Btn kind="main big" icon={Fingerprint} disabled={code.replace(/[^a-z2-7]/gi, "").length < 24} run={() => enroll("recovery", code.trim())}>{t("create_owner")}</Btn>
    <button class="link" type="button" onClick={() => (phase.value = "locked")}>{t("back")}</button></Front>;
}
export function Codes() {
  const text = codes.value.join("\n");
  return <Front title={t("codes_title")}><p>{t("codes_text")}</p><ol class="codes">{codes.value.map((c) => <li key={c}>{c}</li>)}</ol>
    <div class="row"><Btn run={async () => { await copyText(text); toast(t("copied")); }}>{t("copy")}</Btn><Btn run={() => saveFile("nota-kode-pemulihan.txt", text, "text/plain")}>{t("download")}</Btn></div>
    <button class="btn main big" type="button" onClick={() => { codes.value = []; opened(); }}>{t("codes_saved")}</button></Front>;
}
