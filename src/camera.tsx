import { useEffect, useRef, useState } from "preact/hooks";
import { Flashlight, ImagePlus, Minus, Plus, Sparkles, X } from "lucide-preact";
import wasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";
import { plain, rupiah } from "../shared/money";
import type { Product } from "../shared/types";
import { t, type Key } from "./i18n";
import { api, ApiError, byId, cart, hasSession, isOwner, oops, setQty, sums } from "./store";
import { ai, embed, enableAi, encode, match, MODEL_MB, progress, refs, spot, square, type Vec } from "./vision";
import { Thumb } from "./ui";

const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf", "qr_code"];
type Detector = { detect(src: ImageBitmapSource): Promise<{ rawValue: string }[]> };
let detector: Promise<Detector> | null = null;
/** Chrome on Android reads barcodes natively. Windows and iPhone use the bundled reader, which also works offline. */
export const barcodes = () => (detector ??= (async () => {
  const Native = (window as any).BarcodeDetector;
  if (Native) { try { const f: string[] = await Native.getSupportedFormats(); if (f.includes("ean_13")) return new Native({ formats: f.filter((x) => FORMATS.includes(x)) }); } catch { /* use the bundled one */ } }
  const m = await import("barcode-detector/ponyfill");
  m.prepareZXingModule({ overrides: { locateFile: (p: string, prefix: string) => (p.endsWith(".wasm") ? wasmUrl : prefix + p) } });
  return new m.BarcodeDetector({ formats: FORMATS as any }) as unknown as Detector;
})());

let audio: AudioContext | null = null;
export function beep(ok = true) {
  try {
    audio ??= new AudioContext();
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.value = ok ? 1568 : 220; g.gain.setValueAtTime(0.12, audio.currentTime); g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + (ok ? 0.12 : 0.3));
    o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + 0.3);
  } catch { /* sound is a bonus */ }
  navigator.vibrate?.(ok ? 40 : [60, 40, 60]);
}

/**
 * sell: every find goes on the nota and the camera stays open. find: returns one product or barcode.
 * code: returns one barcode. photo: a shutter button that returns a picture.
 */
type Mode = "sell" | "find" | "code" | "photo";
export function Camera({ mode, title, paper, onCode, onProduct, onPhoto, close, done }: {
  mode: Mode; title?: string; paper?: boolean; close: () => void; done?: () => void;
  onCode?: (code: string) => boolean | void; onProduct?: (p: Product) => boolean | void; onPhoto?: (b: ImageBitmap) => void;
}) {
  const video = useRef<HTMLVideoElement>(null), box = useRef<HTMLDialogElement>(null), track = useRef<MediaStreamTrack | null>(null), frame = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState<Key | null>(null), [torch, setTorch] = useState<boolean | null>(null), [guess, setGuess] = useState<number[]>([]), [last, setLast] = useState<number | null>(null);
  const view = useRef<Vec | null>(null), cb = useRef({ onCode, onProduct }); cb.current = { onCode, onProduct };
  const smart = mode === "sell" || mode === "find";

  useEffect(() => {
    const d = box.current!; if (!d.open) d.showModal();
    let stop = false, stream: MediaStream | null = null;
    (async () => {
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
        // The camera's own shape, uncropped: a cropped picture sees too little of the product.
        facingMode: { ideal: "environment" }, width: { ideal: mode === "photo" ? 1920 : 1280 }, resizeMode: "none" } as MediaTrackConstraints }); }
      catch (e) { setErr((e as Error).name === "NotAllowedError" ? "camera_denied" : "camera_none"); return; }
      if (stop) return stream.getTracks().forEach((x) => x.stop());
      const v = video.current!; v.srcObject = stream; await v.play().catch(() => {});
      track.current = stream.getVideoTracks()[0];
      if ((track.current.getCapabilities?.() as any)?.torch) setTorch(false);
      if (mode === "photo") return;
      const det = await barcodes();
      let seen = "", seenAt = 0, codeAt = 0, looked = 0, recent: Map<number, number>[] = [], wide = false;
      while (!stop) {
        try {
          const code = v.readyState >= 2 ? (await det.detect(v))[0]?.rawValue : "", now = Date.now();
          if (stop) break;
          if (code) {
            codeAt = now;
            // The same item held in view counts once; move it away and back to add another.
            if (code !== seen || now - seenAt > 1500) { recent = []; setGuess([]); if (cb.current.onCode?.(code) === true) break; }
            seen = code; seenAt = now;
          } else if (smart && ai.value === "ready" && refs.value.length && now - codeAt > 900 && now - looked > 300 && v.readyState >= 2) {
            looked = now;
            const vec = await embed(square(v, 224, frame.current ? spot(v, frame.current, (wide = !wide) ? 1.7 : 1.15) : undefined)); if (stop) break;
            view.current = vec;
            // Look close and from further back by turns, and keep each product's best score over the last four looks,
            // so neither the distance nor one blurred frame decides.
            recent = [...recent.slice(-3), new Map(match(vec, 12).map((m) => [m.id, m.score]))];
            const sum = new Map<number, number>();
            for (const m of recent) for (const [id, s] of m) sum.set(id, Math.max(sum.get(id) ?? 0, s));
            setGuess([...sum].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id]) => id));
          }
        } catch (e) { console.warn(e); }
        await new Promise((r) => setTimeout(r, 90));
      }
    })();
    return () => { stop = true; stream?.getTracks().forEach((x) => x.stop()); };
  }, []);

  const choose = (id: number) => {
    const p = byId.value.get(id); if (!p) return;
    const first = guess[0], v = view.current;
    const ok = onProduct?.(p);
    if (mode === "sell") { beep(ok !== false); if (ok !== false) setLast(id); }
    if (v && first !== id && isOwner.value && hasSession.value) api("POST", "/api/vision/learn", { product_id: id, vec: encode(v) }).catch(() => {});
  };
  // Product photos keep what is in the frame, at the distance the till will later see it from.
  const shoot = async () => { try { const v = video.current!, at = !paper && frame.current ? spot(v, frame.current, 1.2) : null; onPhoto?.(await (at ? createImageBitmap(v, at.x, at.y, at.s, at.s) : createImageBitmap(v))); } catch (e) { oops(e); } };
  const pickFile = async (f?: File) => { if (f) try { onPhoto?.(await createImageBitmap(f)); } catch (e) { oops(e); } };
  const line = last === null ? null : cart.value.lines.find((l) => l.id === last), lp = line && byId.value.get(line.id);

  return (
    <dialog ref={box} class="camera" aria-label={title ?? t("scan")} onCancel={(e) => { e.preventDefault(); close(); }}>
      <video ref={video} muted playsInline />
      <header>
        <button type="button" class="round" aria-label={t("close")} onClick={close}><X size={24} /></button>
        <b>{title ?? t("scan")}</b>
        {torch !== null ? <button type="button" class="round" aria-label={t("torch")} aria-pressed={torch} onClick={() => { const n = !torch; track.current?.applyConstraints({ advanced: [{ torch: n } as any] }); setTorch(n); }}><Flashlight size={22} /></button> : <i class="round ghost" />}
      </header>
      {err ? <p class="cam-err">{t(err)}</p> : <div ref={frame} class={`frame ${paper ? "page-frame" : ""}`} aria-hidden="true"><i /><i /><i /><i /></div>}
      <footer>
        {mode === "photo" && !err && <p class="cam-hint">{t(paper ? "fill_paper" : "fill_frame")}</p>}
        {mode === "photo" ? (
          <div class="shutter">
            <label class="round" aria-label={t("choose_photo")}><ImagePlus size={22} /><input type="file" accept="image/*" onChange={(e) => pickFile(e.currentTarget.files?.[0])} /></label>
            <button type="button" class="snap" aria-label={t("take_photo")} disabled={!!err} onClick={shoot} />
            <i class="round ghost" />
          </div>
        ) : (
          <>
            {guess.length > 0 ? (
              <div class="guess"><p>{t("maybe")}</p><div>{guess.map((id, i) => { const p = byId.value.get(id); return p && <button type="button" key={id} class={i === 0 ? "top" : ""} onClick={() => choose(id)}><Thumb p={p} /><span>{p.name}</span><b>{plain(p.price)}</b></button>; })}</div></div>
            ) : !line && <p class="cam-hint" aria-live="polite">{t(mode === "sell" ? "scan_hint" : "scan_hint_one")}</p>}
            {smart && !err && <Smart />}
            {mode === "sell" && line && lp && (
              <div class="lastline"><Thumb p={lp} /><div><b>{lp.name}</b><small>{rupiah(lp.price * line.qty)}</small></div>
                <div class="step"><button type="button" aria-label={`- ${lp.name}`} onClick={() => setQty(lp.id, line.qty - 1)}><Minus size={18} /></button><output>{plain(line.qty)}</output><button type="button" aria-label={`+ ${lp.name}`} onClick={() => setQty(lp.id, line.qty + 1)}><Plus size={18} /></button></div></div>
            )}
            {mode === "sell" && cart.value.lines.length > 0 && <button type="button" class="btn main big" onClick={done}>{t("pay")} {rupiah(sums.value.total)}</button>}
          </>
        )}
      </footer>
    </dialog>
  );
}

/** Offers the recogniser once, where it is useful, and says what it still needs. */
function Smart() {
  if (ai.value === "loading") return <div class="smart"><Sparkles size={20} /><span>{t("ai_loading", { n: progress.value })}</span></div>;
  if (ai.value === "off") return <button type="button" class="smart" onClick={() => enableAi().catch(() => oops(new ApiError("network", 0)))}><Sparkles size={20} /><span><b>{t("ai_offer")}</b>{t("ai_offer_size", { mb: MODEL_MB })}</span></button>;
  return refs.value.length ? null : <div class="smart"><Sparkles size={20} /><span>{t(isOwner.value ? "ai_need_photos" : "ai_ask_photos")}</span></div>;
}

/** USB and Bluetooth scanners type like a very fast keyboard and end with Enter. */
export function listenForScanner(on: (code: string) => void) {
  let buf = "", at = 0;
  const h = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    // The event's own clock, so a busy page doesn't make a scan look slow.
    const now = e.timeStamp, slow = now - at > 80;
    at = now;
    if (e.key === "Enter") {
      if (!slow && buf.length >= 5) {
        const el = e.target as HTMLInputElement;
        if (document.querySelector("dialog[open]")) { if (el.closest?.("dialog")) e.preventDefault(); buf = ""; return; }
        e.preventDefault(); e.stopPropagation();
        if (el.tagName === "INPUT") { el.value = ""; el.dispatchEvent(new Event("input", { bubbles: true })); }
        on(buf);
      }
      buf = ""; return;
    }
    if (e.key.length !== 1) return;
    buf = slow ? e.key : buf + e.key;
  };
  addEventListener("keydown", h, true);
  return () => removeEventListener("keydown", h, true);
}
