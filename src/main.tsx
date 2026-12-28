import "@fontsource-variable/plus-jakarta-sans/wght.css";
import { render } from "preact";
import { useEffect } from "preact/hooks";
import { LayoutGrid, LockKeyhole, Menu, Package, ReceiptText, ScanLine } from "lucide-preact";
import "./style.css";
import { t } from "./i18n";
import { Codes, Join, Lock, Recover, Setup } from "./lock";
import { More } from "./more";
import { Sales } from "./sales";
import { cameraOpen, Sell } from "./sell";
import { Stock, stockCamera } from "./stock";
import { boot, hasSession, lock, newVersion, online, oops, phase, queue, settings, unlock, user, view, type View } from "./store";
import { paint, Toasts } from "./ui";
import { wakeAi } from "./vision";

paint();
const VIEWS: Record<View, () => any> = { sell: Sell, stock: Stock, sales: Sales, more: More };
const ICONS = { sell: LayoutGrid, stock: Package, sales: ReceiptText, more: Menu };

function Tab({ v }: { v: View }) {
  const I = ICONS[v];
  return <button type="button" data-tab={v} aria-current={v === view.value ? "page" : undefined} onClick={() => (view.value = v)}><I size={24} /><span>{t(v)}</span></button>;
}
function Shell() {
  const V = VIEWS[view.value], mine = queue.value.filter((q) => q.user.id === user.value?.id).length;
  useEffect(wakeAi, [hasSession.value]);
  return (
    <div class="app">
      <nav aria-label="Menu">
        <i class="mark" title={settings.value.store_name}><ReceiptText size={24} /></i>
        <Tab v="sell" /><Tab v="stock" />
        <button type="button" class="shoot" aria-label={t("scan")} onClick={() => { if (view.value === "stock") stockCamera.value = true; else { view.value = "sell"; cameraOpen.value = true; } }}><ScanLine size={28} /></button>
        <Tab v="sales" /><Tab v="more" />
        <button type="button" class="lockit" aria-label={t("lock_now")} title={t("lock_now")} onClick={() => lock()}><LockKeyhole size={22} /></button>
      </nav>
      <main>
        {!online.value ? <p class="strip">{t("offline")}. {t("sold_offline")}</p> : !hasSession.value && <p class="strip">{t("signin_again", { n: mine })} <button type="button" onClick={() => unlock().catch(oops)}>{t("signin")}</button></p>}
        {newVersion.value && <p class="strip calm">{t("version_ready")} <button type="button" onClick={() => newVersion.value!()}>{t("reload")}</button></p>}
        <V />
      </main>
    </div>
  );
}
/** A version downloaded earlier takes over now, before anyone signs in. The page then reloads by itself. */
async function takeUpdate() {
  const sw = navigator.serviceWorker;
  if (!sw?.controller) return;
  const waiting = (await sw.getRegistration().catch(() => undefined))?.waiting;
  if (waiting) { waiting.postMessage("update-if-alone"); await new Promise((r) => setTimeout(r, 2000)); }
}
function App() {
  useEffect(() => { takeUpdate().then(boot); }, []);
  const p = phase.value;
  return <>{p === "loading" ? <main class="front" aria-busy="true" /> : p === "setup" ? <Setup /> : p === "join" ? <Join /> : p === "recover" ? <Recover /> : p === "locked" ? <Lock /> : p === "codes" ? <Codes /> : <Shell />}<Toasts /></>;
}
render(<App />, document.getElementById("app")!);
addEventListener("hashchange", () => { if (/^#(setup|join)=/.test(location.hash)) location.reload(); });

if ("serviceWorker" in navigator && !import.meta.env.DEV) {
  navigator.serviceWorker.register("/sw.js").then((reg) => {
    const ready = (w: ServiceWorker | null) => w && navigator.serviceWorker.controller && (newVersion.value = () => w.postMessage("update"));
    ready(reg.waiting);
    reg.addEventListener("updatefound", () => { const w = reg.installing; w?.addEventListener("statechange", () => w.state === "installed" && ready(w)); });
    setInterval(() => reg.update().catch(() => {}), 3600_000);
    // Phones pause that timer in the background, so look again whenever the app comes back.
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
  }).catch(() => {});
  let had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (had) location.reload(); had = true; });
  navigator.storage?.persist?.();
}
