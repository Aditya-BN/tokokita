import { computed, effect, signal } from "@preact/signals";
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { totals, type Discount } from "../shared/money";
import type { Payment, Product, Sale, SaleInput, Settings, User } from "../shared/types";
import { has, lang, t, type Key } from "./i18n";

// ---- small persistent values ----
export function load<T>(k: string, or: T): T { try { return JSON.parse(localStorage.getItem(k) ?? "") ?? or; } catch { return or; } }
export function store(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } }

export type Phase = "loading" | "setup" | "join" | "recover" | "locked" | "codes" | "open";
export type View = "sell" | "stock" | "sales" | "more";
export type Queued = SaleInput & { user: { id: string; name: string }; local: Sale; error?: string };

export const phase = signal<Phase>("loading");
export const view = signal<View>("sell");
export const user = signal<User | null>(null);
export const settings = signal<Settings>(load("settings", {
  store_name: "Nota", store_address: "", store_phone: "", receipt_footer: "", lang: "id", tz: 7, tax_rate: 0,
  tax_inclusive: true, allow_negative: false, cashier_discount: 0, lock_minutes: 5,
}));
export const products = signal<Product[]>(load("catalogue", []));
export const online = signal(navigator.onLine);
export const hasSession = signal(false); // false while unlocked offline
export const queue = signal<Queued[]>(load("queue", []));
export const codes = signal<string[]>([]);
export const tick = signal({ sale: 0, people: 0 }); // bumped by live events so open screens refetch
export const isOwner = computed(() => user.value?.role === "owner");
export const newVersion = signal<(() => void) | null>(null);

// ---- messages ----
export type Toast = { id: number; text: string; bad?: boolean; action?: { label: string; run: () => void } };
export const toasts = signal<Toast[]>([]);
export function toast(text: string, opt: Omit<Toast, "id" | "text"> = {}) {
  const id = Date.now() + Math.random();
  toasts.value = [...toasts.value.slice(-2), { id, text, ...opt }];
  setTimeout(() => (toasts.value = toasts.value.filter((x) => x.id !== id)), opt.action ? 8000 : opt.bad ? 6000 : 2600);
}

// ---- requests ----
export class ApiError extends Error {
  constructor(public code: string, public status: number, public data: Record<string, unknown> = {}) { super(code); }
}
/** No answer, or the server is out: nothing was refused, so the same request can go again later. */
const outage = (e: unknown) => e instanceof ApiError && (e.code === "network" || e.status >= 500);
export function explain(e: unknown): string {
  if (!(e instanceof ApiError)) { console.error(e); return t("e_server"); }
  const items = (e.data.items as { name: string; stock?: number }[] | undefined)?.map((i) => (i.stock === undefined ? i.name : `${i.name} (${i.stock})`)).join(", ");
  const k = `e_${e.code}`;
  return has(k) ? t(k as Key, { ...(e.data as Record<string, string>), items: items ?? "" }) : t("e_server");
}
export const oops = (e: unknown) => toast(explain(e), { bad: true });

let key = sessionStorage.getItem("k") ?? "";
function setKey(k: string) { key = k; hasSession.value = !!k; if (k) sessionStorage.setItem("k", k); else sessionStorage.removeItem("k"); }

async function call<T>(method: string, path: string, data?: unknown, wait = 20_000): Promise<T> {
  let r: Response;
  try {
    r = await fetch(path, {
      method, credentials: "same-origin", signal: AbortSignal.timeout(wait),
      headers: { ...(key ? { "X-Nota-Key": key } : {}), ...(method === "GET" ? {} : { "Content-Type": "application/json" }) },
      body: method === "GET" ? undefined : JSON.stringify(data ?? {}),
    });
  } catch { throw new ApiError("network", 0); }
  const j = (await r.json().catch(() => null)) as Record<string, unknown> | null;
  // The app always answers with a JSON object, and names the error when it refuses. Anything else, such as Cloudflare's
  // page at the daily limit or a Wi-Fi sign-in page, never came from the app, so whatever its status, the server is out.
  if (!j || typeof j !== "object" || (!r.ok && typeof j.error !== "string")) throw new ApiError("server", 503);
  if (!r.ok) throw new ApiError(String(j.error), r.status, j);
  return j as T;
}
export async function api<T = Record<string, unknown>>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, data?: unknown, wait?: number): Promise<T> {
  try { return await call<T>(method, path, data, wait); } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    if (e.code === "confirm_again") { await confirmAgain(); return call<T>(method, path, data, wait); }
    if (e.status === 401 && phase.value === "open") { setKey(""); lock(false); }
    throw e;
  }
}

// ---- fingerprint and face ----
function passkeyError(e: unknown) {
  if (e instanceof ApiError) return e;
  const n = (e as Error)?.name;
  return new ApiError(n === "InvalidStateError" ? "exists" : "cancelled", 0);
}
type Welcome = { key: string; user: User; credId: string; settings: Settings; codes?: string[] };
function enter(w: Welcome) {
  setKey(w.key); user.value = w.user; applySettings(w.settings); store("last", { ...w.user, credId: w.credId });
  if (w.codes) { codes.value = w.codes; phase.value = "codes"; } else opened();
}
function applySettings(s: Settings) {
  settings.value = s; store("settings", s);
  if (!localStorage.getItem("lang")) lang.value = s.lang;
}
export function opened() {
  phase.value = "open"; touch();
  if (hasSession.value) { refreshProducts().catch(() => {}); connectLive(); if (queue.value.length) flush(); }
}
export async function unlock() {
  if (!online.value) return unlockOffline();
  // No answer, or the server is out or over its daily limit: a locked till still has to sell, so let the device check the person.
  // An open till has nothing to gain from that, so there the reason is shown instead.
  const offlineIfOut = (e: unknown) => { if (outage(e) && phase.value !== "open" && load("last", null)) return unlockOffline(); throw e; };
  let o;
  try { o = await call<any>("POST", "/api/auth/options"); } catch (e) { return offlineIfOut(e); }
  let response, w: Welcome;
  try { response = await startAuthentication({ optionsJSON: o }); } catch (e) { throw passkeyError(e); }
  try { w = await call<Welcome>("POST", "/api/auth/verify", { response }); } catch (e) { return offlineIfOut(e); }
  enter(w);
}
/** Without internet the device itself checks the person. That opens selling only; the server still wants a real sign-in later. */
async function unlockOffline() {
  const last = load<(User & { credId: string }) | null>("last", null);
  if (!last) throw new ApiError("network", 0);
  const rnd = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
  try {
    await startAuthentication({ optionsJSON: { challenge: rnd, rpId: location.hostname, userVerification: "required", timeout: 60_000, allowCredentials: [{ id: last.credId, type: "public-key" }] } });
  } catch (e) { throw passkeyError(e); }
  setKey(""); user.value = { id: last.id, name: last.name, role: last.role }; view.value = "sell"; opened();
}
async function confirmAgain() {
  const o = await call<any>("POST", "/api/auth/again/options");
  let response;
  try { response = await startAuthentication({ optionsJSON: o }); } catch (e) { throw passkeyError(e); }
  await call("POST", "/api/auth/again/verify", { response });
}
export async function enroll(kind: "setup" | "invite" | "recovery", token: string, extra: { name?: string; store?: string } = {}) {
  const { options } = await call<any>("POST", "/api/enroll/options", { kind, token, ...extra });
  let response;
  try { response = await startRegistration({ optionsJSON: options }); } catch (e) { throw passkeyError(e); }
  const w = await call<Welcome>("POST", "/api/enroll/verify", { response, label: deviceName() });
  history.replaceState(null, "", "/");
  enter(w);
}
function deviceName() {
  const u = navigator.userAgent;
  const os = /iPhone/.test(u) ? "iPhone" : /iPad/.test(u) ? "iPad" : /Android/.test(u) ? "Android" : /Windows/.test(u) ? "Windows" : /Mac/.test(u) ? "Mac" : /Linux/.test(u) ? "Linux" : "Perangkat";
  const b = /Edg\//.test(u) ? "Edge" : /Firefox\//.test(u) ? "Firefox" : /Chrome\/|CriOS/.test(u) ? "Chrome" : /Safari\//.test(u) ? "Safari" : "";
  return b ? `${os}, ${b}` : os;
}
/** True when the lock screen should ask for the fingerprint by itself: on opening or coming back, not when locked on purpose. */
export let askNow = true;
export function lock(tellServer = true, ask = false) {
  askNow = ask;
  if (tellServer && key) call("POST", "/api/auth/logout").catch(() => {});
  setKey(""); ws?.close(); ws = null; phase.value = "locked";
}

// ---- lock when left alone ----
let lastTouch = Date.now();
function touch() { lastTouch = Date.now(); sessionStorage.setItem("at", String(lastTouch)); }
for (const e of ["pointerdown", "keydown", "wheel"]) addEventListener(e, () => { if (Date.now() - lastTouch > 3000 && !idleTooLong()) touch(); }, { passive: true, capture: true });
/** For work the owner started and is waiting for, such as a long backup. */
export const stayOpen = () => { if (phase.value === "open") touch(); };
const idleTooLong = () => Date.now() - lastTouch > settings.value.lock_minutes * 60_000;
const checkIdle = (ask: boolean) => { if (phase.value === "open" && idleTooLong()) lock(true, ask); };
setInterval(() => checkIdle(false), 5000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  checkIdle(true);
  if (phase.value === "open" && hasSession.value) { refreshProducts().catch(() => {}); if (!ws) connectLive(); flush(); }
});

// ---- live updates ----
let visionChanged = () => {};
export const onVision = (f: () => void) => { visionChanged = f; };
let ws: WebSocket | null = null, retry = 0;
async function connectLive() {
  if (!hasSession.value) return;
  ws?.close(); ws = null;
  try {
    const { ticket } = await call<{ ticket: string }>("POST", "/api/live/ticket");
    const s = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/live`, ["nota", ticket]);
    ws = s;
    const ping = setInterval(() => s.readyState === 1 && s.send("ping"), 30_000);
    // Fetch once more now: a change between the last fetch and this moment would otherwise go unseen.
    s.onopen = () => { retry = 0; refreshProducts().catch(() => {}); };
    s.onmessage = (m) => {
      if (m.data === "pong") return;
      const e = JSON.parse(m.data);
      if (e.type === "stock") {
        const now = new Map<number, number>(e.data);
        setProducts(products.value.map((p) => (now.has(p.id) ? { ...p, stock: now.get(p.id)! } : p)));
      } else if (e.type === "products") refreshProducts().catch(() => {});
      else if (e.type === "vision") visionChanged();
      else if (e.type === "sale") tick.value = { ...tick.value, sale: tick.value.sale + 1 };
      else if (e.type === "settings") call<{ settings: Settings }>("GET", "/api/me").then((r) => applySettings(r.settings)).catch(() => {});
    };
    s.onclose = (e) => {
      clearInterval(ping);
      if (ws !== s) return;
      ws = null;
      if (e.code === 4001) { call("GET", "/api/me").then(again, () => { if (phase.value === "open") lock(false); }); return; }
      again();
    };
  } catch { again(); }
}
function again() { if (phase.value === "open" && hasSession.value) setTimeout(() => { if (!ws && phase.value === "open") connectLive(); }, Math.min(30_000, 1000 * 2 ** retry++)); }

function setProducts(list: Product[]) {
  products.value = list;
  // The copy kept for offline selling never includes cost prices.
  store("catalogue", list.filter((p) => !p.archived).map(({ cost: _, ...p }) => p));
}
export async function refreshProducts() { setProducts((await api<{ products: Product[] }>("GET", "/api/products")).products); }

addEventListener("online", () => { online.value = true; if (phase.value === "open" && hasSession.value) { connectLive(); refreshProducts().catch(() => {}); flush(); } });
addEventListener("offline", () => (online.value = false));

// ---- the nota being written ----
export type CartLine = { id: number; qty: number };
export type Cart = { lines: CartLine[]; discount: Discount };
const none: Cart = { lines: [], discount: { type: "amount", value: 0 } };
export const cart = signal<Cart>(load("cart", none));
export const held = signal<(Cart & { at: number })[]>(load("held", []));
effect(() => { store("cart", cart.value); });
effect(() => { store("held", held.value); });
effect(() => { store("queue", queue.value); });
export const byId = computed(() => new Map(products.value.map((p) => [p.id, p])));
export const lines = computed(() => cart.value.lines.flatMap((l) => { const p = byId.value.get(l.id); return p ? [{ ...l, p, price: p.price, total: p.price * l.qty }] : []; }));
export const sums = computed(() => totals(lines.value, cart.value.discount, { rate: settings.value.tax_rate, inclusive: settings.value.tax_inclusive }));

export function setQty(id: number, qty: number) {
  const p = byId.value.get(id);
  if (!p) return false;
  if (qty > 0 && p.track_stock && !settings.value.allow_negative && qty > p.stock) {
    toast(t("e_out_of_stock", { items: `${p.name} (${Math.max(0, p.stock)})` }), { bad: true });
    if (p.stock <= 0) return false;
    qty = p.stock;
  }
  const at = cart.value.lines.findIndex((l) => l.id === id), next = [...cart.value.lines];
  if (qty <= 0) { if (at >= 0) next.splice(at, 1); }
  else if (at >= 0) next[at] = { id, qty }; else next.push({ id, qty });
  cart.value = { ...cart.value, lines: next, ...(next.length ? {} : { discount: none.discount }) };
  return true;
}
export const add = (id: number) => setQty(id, (cart.value.lines.find((l) => l.id === id)?.qty ?? 0) + 1);
export const clearCart = () => (cart.value = none);
export function clearWithUndo() { const was = cart.value; clearCart(); toast(t("cleared"), { action: { label: t("undo"), run: () => { cart.value = was; } } }); }
export function hold() { if (cart.value.lines.length) { held.value = [...held.value, { ...cart.value, at: Date.now() }]; clearCart(); } }
export function resume(i: number) {
  const h = held.value[i], now = cart.value;
  held.value = [...held.value.filter((_, x) => x !== i), ...(now.lines.length ? [{ ...now, at: Date.now() }] : [])];
  cart.value = { lines: h.lines, discount: h.discount };
}

// ---- selling ----
export async function sell(payment: Payment, tendered: number, note: string): Promise<{ sale: Sale; offline: boolean }> {
  const s = sums.value, ls = lines.value, u = user.value!, now = Date.now();
  const input: SaleInput = {
    id: crypto.randomUUID(), created_at: now, offline: false, items: ls.map((l) => ({ id: l.id, qty: l.qty, price: l.price })),
    discount: cart.value.discount, payment, tendered: payment === "cash" ? tendered : s.total, note, expected: s.total,
  };
  if (hasSession.value && online.value) {
    try {
      const { sale } = await api<{ sale: Sale }>("POST", "/api/sales", input);
      clearCart(); return { sale, offline: false };
    } catch (e) {
      const { code } = e as ApiError;
      if (code === "price_changed" || code === "out_of_stock" || code === "product_gone") await refreshProducts().catch(() => {});
      // No answer, or the server is down or over its daily limit: the customer is still at the counter, so keep
      // the sale here. It goes out later under the same id, and the server keeps only one.
      if (!outage(e)) throw e;
    }
  }
  const local: Sale = {
    id: input.id, number: "", user_name: u.name, created_at: now, qty: ls.reduce((n, l) => n + l.qty, 0), ...s, tax_rate: settings.value.tax_rate,
    tax_inclusive: settings.value.tax_inclusive ? 1 : 0, payment, tendered: input.tendered, change_due: Math.max(0, input.tendered - s.total), note, offline: 1, flags: "",
    voided_at: null, voided_by: null, void_reason: null,
    items: ls.map((l, i) => ({ line: i + 1, product_id: l.id, name: l.p.name, barcode: l.p.barcode, price: l.price, qty: l.qty, total: l.total })),
  };
  const next = [...queue.value, { ...input, offline: true, user: { id: u.id, name: u.name }, local }];
  // If it can't be written to this device, say so now rather than lose a sale quietly.
  if (!store("queue", next)) throw new ApiError("server", 0);
  queue.value = next;
  const sold = new Map(input.items.map((i) => [i.id, i.qty]));
  setProducts(products.value.map((p) => (p.track_stock && sold.has(p.id) ? { ...p, stock: p.stock - sold.get(p.id)! } : p)));
  clearCart();
  return { sale: local, offline: true };
}
let flushing = false;
export async function flush() {
  if (flushing || !hasSession.value || !user.value) return;
  flushing = true;
  try {
    for (const q of queue.value.filter((x) => x.user.id === user.value?.id)) {
      const { user: _u, local: _l, error: _e, ...input } = q;
      try {
        const { held } = await api<{ held?: boolean }>("POST", "/api/sales", input);
        if (held) toast(t("held_sent"), { bad: true });
        queue.value = queue.value.filter((x) => x.id !== q.id);
      } catch (e) {
        const x = e as ApiError;
        if (outage(x) || x.status === 401) break;
        queue.value = queue.value.map((y) => (y.id === q.id ? { ...y, error: x.code } : y));
      }
    }
    if (hasSession.value) await refreshProducts().catch(() => {});
    tick.value = { ...tick.value, sale: tick.value.sale + 1 };
  } finally { flushing = false; }
}
setInterval(() => { if (queue.value.some((q) => q.user.id === user.value?.id && !q.error)) flush(); }, 20_000);

// ---- opening the app ----
export const hashToken = () => /^#(setup|join)=([\w-]{8,200})$/.exec(location.hash);
export async function boot() {
  if (!localStorage.getItem("lang")) lang.value = settings.value.lang; // until someone picks one here, follow the shop
  let h = hashToken();
  if (h?.[1] === "setup") {
    // A setup link works once. After that it only opens the app, so nobody fills in a form that must fail.
    try { if ((await call<{ ready: boolean }>("GET", "/api/status")).ready) { history.replaceState(null, "", "/"); h = null; } } catch { /* the form says what is wrong */ }
  }
  if (h) { setKey(""); phase.value = h[1] === "setup" ? "setup" : "join"; return; }
  lastTouch = Number(sessionStorage.getItem("at")) || 0;
  if (key && !idleTooLong()) {
    // Same tab reloaded a moment ago: no need to ask twice.
    try { const m = await call<{ user: User; settings: Settings }>("GET", "/api/me"); hasSession.value = true; user.value = m.user; applySettings(m.settings); opened(); return; } catch { /* ask */ }
  }
  setKey("");
  if (!load("last", null)) {
    try { if (!(await call<{ ready: boolean }>("GET", "/api/status")).ready) { phase.value = "setup"; return; } } catch { /* offline first run */ }
  }
  phase.value = "locked";
}
