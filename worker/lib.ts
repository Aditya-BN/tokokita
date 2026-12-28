import type { Role, Settings } from "../shared/types";
import type { Hub } from "./hub";

export interface Env {
  DB: D1Database;
  HUB: DurableObjectNamespace<Hub>;
  ASSETS: Fetcher;
  AUTH_LIMIT?: RateLimit;
  AI?: Ai;
  /** Only set in local tests, to stand in for Workers AI. */
  AI_TEST_BASE?: string;
  APP_SECRET: string;
  SETUP_TOKEN: string;
  /** Only set in local tests, to point at a stand-in for Google. */
  GOOGLE_TEST_BASE?: string;
}
export type Session = { idHash: string; authAt: number; credId: string };
export type Me = { id: string; name: string; role: Role };
export type C = {
  req: Request; env: Env; ctx: ExecutionContext; url: URL; p: Record<string, string>;
  me: Me; session: Session;
};

export class Fail extends Error {
  constructor(public status: number, public code: string, public extra: Record<string, unknown> = {}) { super(code); }
}
export const bad = (field: string) => new Fail(400, "invalid", { field });

const enc = new TextEncoder();
export const b64u = (b: ArrayBuffer | Uint8Array) => {
  let s = "";
  for (const x of b instanceof Uint8Array ? b : new Uint8Array(b)) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export const unb64u = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
export const token = (bytes = 32) => b64u(crypto.getRandomValues(new Uint8Array(bytes)));
export const sha = async (s: string) => b64u(await crypto.subtle.digest("SHA-256", enc.encode(s)));

const hmacKey = (secret: string) =>
  crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
/** Signed, expiring value that the browser may carry but not alter. `use` keeps one kind from standing in for another. */
export async function seal(env: Env, use: string, data: object, ttlMs: number) {
  const body = b64u(enc.encode(JSON.stringify({ ...data, exp: Date.now() + ttlMs })));
  return `${body}.${b64u(await crypto.subtle.sign("HMAC", await hmacKey(env.APP_SECRET), enc.encode(`${use}:${body}`)))}`;
}
export async function unseal<T>(env: Env, use: string, value: string | undefined): Promise<(T & { exp: number }) | null> {
  const [body, mac] = (value ?? "").split(".");
  if (!body || !mac) return null;
  try {
    if (!(await crypto.subtle.verify("HMAC", await hmacKey(env.APP_SECRET), unb64u(mac), enc.encode(`${use}:${body}`)))) return null;
    const data = JSON.parse(new TextDecoder().decode(unb64u(body)));
    return data.exp > Date.now() ? data : null;
  } catch { return null; }
}
/** A secret for one purpose, worked out from APP_SECRET, so it never has to be stored. */
export const derive = async (env: Env, use: string) => b64u(await crypto.subtle.sign("HMAC", await hmacKey(env.APP_SECRET), enc.encode(`derive:${use}`)));
export async function hmac(secret: string, text: string) {
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(text)))));
}
export async function sameSecret(a: string, b: string) {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

export const cookies = (req: Request) =>
  Object.fromEntries((req.headers.get("Cookie") ?? "").split(/;\s*/).map((c) => [c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1)]));
export const cookie = (name: string, value: string, maxAge?: number) =>
  `__Host-${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict${maxAge === undefined ? "" : `; Max-Age=${maxAge}`}`;

export function json(data: unknown, status = 200, setCookies: string[] = []) {
  const h = new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  for (const c of setCookies) h.append("Set-Cookie", c);
  return new Response(JSON.stringify(data), { status, headers: h });
}

// ---- input checks ----
const MAX_BODY = 512 * 1024;
export async function body(req: Request, max = MAX_BODY): Promise<Record<string, unknown>> {
  if (!req.headers.get("Content-Type")?.startsWith("application/json")) throw new Fail(415, "invalid", { field: "content-type" });
  if (Number(req.headers.get("Content-Length") ?? 0) > max) throw new Fail(413, "too_large");
  // Count while reading: Content-Length can be missing or wrong.
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (req.body) for await (const c of req.body as unknown as AsyncIterable<Uint8Array>) {
    size += c.byteLength;
    if (size > max) throw new Fail(413, "too_large");
    chunks.push(c);
  }
  try {
    const v = JSON.parse(await new Blob(chunks).text());
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch { /* falls through */ }
  throw bad("body");
}
// Strips control characters, which could otherwise reach a receipt printer as commands.
export function str(v: unknown, field: string, max: number, min = 0): string {
  if (v === undefined || v === null) v = "";
  if (typeof v !== "string") throw bad(field);
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").trim();
  if (s.length < min || s.length > max) throw bad(field);
  return s;
}
export function int(v: unknown, field: string, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max) throw bad(field);
  return v;
}
export const MONEY = 1_000_000_000_000;
export function oneOf<T extends string>(v: unknown, field: string, set: readonly T[]): T {
  if (!set.includes(v as T)) throw bad(field);
  return v as T;
}
export function uuid(v: unknown, field: string): string {
  if (typeof v !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v)) throw bad(field);
  return v;
}

// ---- settings ----
export const DEFAULTS: Settings = {
  store_name: "Toko Saya", store_address: "", store_phone: "", receipt_footer: "Terima kasih", lang: "id", tz: 7,
  tax_rate: 0, tax_inclusive: true, allow_negative: false, cashier_discount: 0, lock_minutes: 5,
};
export type FullSettings = Settings & { sheet_id: string; script_url: string; sheet_title: string; sheet_error: string; sheet_synced_at: number; sheet_clear: boolean };
export type SettingRow = { key: string; value: string };
export const readSettings = (env: Env) => env.DB.prepare("SELECT key, value FROM settings");
export function asSettings(rows: SettingRow[]): FullSettings {
  const base: FullSettings = { ...DEFAULTS, sheet_id: "", script_url: "", sheet_title: "", sheet_error: "", sheet_synced_at: 0, sheet_clear: false };
  return Object.assign(base, Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value)])));
}
export const settings = async (env: Env) => asSettings((await readSettings(env).all<SettingRow>()).results);
export function publicSettings(s: FullSettings): Settings {
  return Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, s[k as keyof Settings]])) as Settings;
}
export const putSetting = (env: Env, key: string, value: unknown) =>
  env.DB.prepare("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=?2").bind(key, JSON.stringify(value));

export const audit = (env: Env, who: string, action: string, detail = "") =>
  env.DB.prepare("INSERT INTO audit(at,user_name,action,detail) VALUES(?,?,?,?)").bind(Date.now(), who, action, detail.slice(0, 300));

export const hub = (env: Env) => env.HUB.getByName("main");
/** Tell other devices, and wake the Sheets sync. A lost message only delays things, so it must not fail the request. */
export function notify(c: C, events: { type: string; to?: Role; data?: unknown }[]) {
  c.ctx.waitUntil(hub(c.env).notify(events).catch((e) => console.error(JSON.stringify({ msg: "notify failed", error: String(e) }))));
}
export const isConstraint = (e: unknown, what: string) => String(e).includes(what);
