import { signal } from "@preact/signals";
import { api, hasSession, isOwner, load, onVision, products, store } from "./store";

const MODEL = "/ai/dinov2-small-q8.onnx", CACHE = "nota-ai-1", FILES = [MODEL, "/ai/ort-wasm-simd-threaded.wasm", "/ai/ort-wasm-simd-threaded.mjs"];
export const MODEL_MB = 39;
export type Vec = Uint8Array;
/** off: not on this device. loading: downloading or starting. */
export const ai = signal<"off" | "loading" | "ready">("off");
export const progress = signal(0);
type Ref = { p: number; shape: Int8Array; colour: Uint8Array; sl: number; cl: number };
export const refs = signal<Ref[]>([]);

let worker: Worker | null = null, seq = 0;
const waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
function ask<T>(msg: object, move: Transferable[] = []): Promise<T> {
  return new Promise((ok, no) => { const id = ++seq; waiting.set(id, { ok, no }); worker!.postMessage({ id, ...msg }, move); });
}

const b64 = (v: Uint8Array) => btoa(String.fromCharCode(...v));
export const encode = b64;
function unpack(p: number, s: string): Ref {
  const b = Uint8Array.from(atob(s), (c) => c.charCodeAt(0)), shape = new Int8Array(b.buffer, 0, 384), colour = b.slice(384);
  return { p, shape, colour, sl: Math.hypot(...shape), cl: Math.hypot(...colour) || 1 };
}
export async function loadRefs() {
  if (!hasSession.value) { if (!refs.value.length) refs.value = load<[number, string][]>("refs", []).map(([p, v]) => unpack(p, v)); return; }
  const r = await api<{ refs: { p: number; v: string | null; k: string | null }[] }>("GET", "/api/vision");
  const have = r.refs.filter((x) => x.v).map((x) => [x.p, x.v!] as [number, string]);
  refs.value = have.map(([p, v]) => unpack(p, v)); store("refs", have);
  if (ai.value === "ready" && isOwner.value) fill(r.refs.filter((x) => x.k).map((x) => x.k!));
}
onVision(() => loadRefs().catch(() => {}));

/** Photos added on a device without the recogniser: work their numbers out here. */
let filling = false;
async function fill(keys: string[]) {
  if (filling || !keys.length) return;
  filling = true;
  try {
    for (const k of keys) { const bmp = await createImageBitmap(await (await fetch(`/photo/${k}`)).blob()); await api("PUT", `/api/photos/${k}/vec`, { vec: b64(await embed(square(bmp, 224))) }); }
    await loadRefs();
  } catch (e) { console.warn(e); } finally { filling = false; }
}

/** Downloads once, keeps it on this device, then starts in about a second. */
export async function enableAi() {
  if (ai.value !== "off") return;
  ai.value = "loading"; progress.value = 0;
  try {
    const c = await caches.open(CACHE);
    let done = 0, model: ArrayBuffer | null = null;
    for (const f of FILES) {
      let r = await c.match(f);
      if (!r) {
        const net = await fetch(f);
        if (!net.ok || !net.body) throw new Error(`${f} ${net.status}`);
        const parts: Uint8Array[] = [], rd = net.body.getReader();
        for (;;) { const { done: end, value } = await rd.read(); if (end) break; parts.push(value); done += value.length; progress.value = Math.min(99, Math.round((done / (MODEL_MB * 1e6)) * 100)); }
        await c.put(f, new Response(new Blob(parts as BlobPart[]), { headers: { "Content-Type": net.headers.get("Content-Type") ?? "application/octet-stream" } }));
        r = (await c.match(f))!;
      }
      if (f === MODEL) model = await r.arrayBuffer();
    }
    worker = new Worker(new URL("./vision.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e) => { const w = waiting.get(e.data.id); waiting.delete(e.data.id); if (e.data.error) w?.no(new Error(e.data.error)); else w?.ok(e.data.vec ?? true); };
    worker.onerror = (e) => { for (const w of waiting.values()) w.no(new Error(e.message)); waiting.clear(); };
    await ask({ model }, [model!]);
    ai.value = "ready"; store("ai", true);
    await loadRefs().catch(() => {});
  } catch (e) { console.error(e); worker?.terminate(); worker = null; ai.value = "off"; throw e; }
}
export async function disableAi() { worker?.terminate(); worker = null; ai.value = "off"; store("ai", false); await caches.delete(CACHE); }
/** Start by itself on devices where it was switched on before. */
export function wakeAi() { if (load("ai", false)) enableAi().catch(() => {}); else loadRefs().catch(() => {}); }

export const embed = (image: ImageData) => ask<Vec>({ image });

/** Nearest products to what the camera sees, best first. */
export function match(v: Vec, take = 5): { id: number; score: number }[] {
  const shape = new Int8Array(v.buffer, v.byteOffset, 384), colour = v.subarray(384), sl = Math.hypot(...shape), cl = Math.hypot(...colour) || 1, best = new Map<number, number>();
  for (const r of refs.value) {
    let a = 0, b = 0;
    for (let i = 0; i < 384; i++) a += shape[i] * r.shape[i];
    for (let i = 0; i < 144; i++) b += colour[i] * r.colour[i];
    const s = a / (sl * r.sl) + (0.3 * b) / (cl * r.cl);
    if (s > (best.get(r.p) ?? -1)) best.set(r.p, s);
  }
  const live = new Set(products.value.filter((p) => !p.archived).map((p) => p.id));
  return [...best].filter(([id, s]) => s > 0.7 && live.has(id)).map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score).slice(0, take);
}

// ---- pictures ----
type Pic = HTMLVideoElement | ImageBitmap;
const size = (s: Pic) => (s instanceof HTMLVideoElement ? [s.videoWidth, s.videoHeight] : [s.width, s.height]);
export type Spot = { x: number; y: number; s: number };
/** Where the on-screen frame falls in the camera picture, given that the picture is zoomed to cover the screen. */
export function spot(v: HTMLVideoElement, frame: Element, wider = 1): Spot {
  const a = v.getBoundingClientRect(), f = frame.getBoundingClientRect(), k = Math.max(a.width / v.videoWidth, a.height / v.videoHeight);
  const s = Math.min((f.width * wider) / k, v.videoWidth, v.videoHeight), mid = (at: number, from: number, len: number, full: number) => (at - from - len / 2) / k + full / 2 - s / 2;
  const keep = (n: number, max: number) => Math.max(0, Math.min(max - s, n));
  return { s, x: keep(mid(f.x + f.width / 2, a.x, a.width, v.videoWidth), v.videoWidth), y: keep(mid(f.y + f.height / 2, a.y, a.height, v.videoHeight), v.videoHeight) };
}
/** The given square, or the middle one. */
export function square(src: Pic, px: number, at?: Spot): ImageData {
  const [w, h] = size(src), s = at?.s ?? Math.min(w, h), c = new OffscreenCanvas(px, px), g = c.getContext("2d", { willReadFrequently: true })!;
  g.imageSmoothingQuality = "high"; g.drawImage(src, at?.x ?? (w - s) / 2, at?.y ?? (h - s) / 2, s, s, 0, 0, px, px);
  return g.getImageData(0, 0, px, px);
}
export async function toJpeg(src: Pic, opt: { square?: number; long?: number; quality?: number }): Promise<string> {
  const [w, h] = size(src);
  let c: OffscreenCanvas;
  if (opt.square) { const s = Math.min(w, h); c = new OffscreenCanvas(opt.square, opt.square); const g = c.getContext("2d")!; g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = "high"; g.drawImage(src, (w - s) / 2, (h - s) / 2, s, s, 0, 0, c.width, c.height); }
  else { const k = Math.min(1, (opt.long ?? 1400) / Math.max(w, h)); c = new OffscreenCanvas(Math.round(w * k), Math.round(h * k)); const g = c.getContext("2d")!; g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(src, 0, 0, c.width, c.height); }
  const b = new Uint8Array(await (await c.convertToBlob({ type: "image/jpeg", quality: opt.quality ?? 0.82 })).arrayBuffer());
  let s = ""; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
}
/** Saves a picture of a product; the numbers go along when this device can work them out. */
export async function savePhoto(productId: number, bmp: ImageBitmap) {
  const image = await toJpeg(bmp, { square: 320, quality: 0.8 });
  const vec = ai.value === "ready" ? b64(await embed(square(bmp, 224))) : null;
  await api("POST", `/api/products/${productId}/photos`, { image, vec });
}
