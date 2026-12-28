import * as ort from "onnxruntime-web/wasm";

/** Runs the recogniser off the main thread so the camera and buttons never stutter. Pictures never leave the device. */
let session: ort.InferenceSession | null = null;
ort.env.wasm.wasmPaths = "/ai/";
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)) : 1;

const SIZE = 224, MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
function shape(px: Uint8ClampedArray) {
  const n = SIZE * SIZE, x = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) x[c * n + i] = (px[i * 4 + c] / 255 - MEAN[c]) / STD[c];
  return new ort.Tensor("float32", x, [1, 3, SIZE, SIZE]);
}
/** How much of each colour is in the middle of the picture. Tells apart flavours that share a package shape. */
function colours(px: Uint8ClampedArray) {
  const h = new Float32Array(144), a = Math.round(SIZE * 0.146), z = SIZE - a;
  let n = 0;
  for (let y = a; y < z; y += 2) for (let x = a; x < z; x += 2) {
    const i = (y * SIZE + x) * 4, r = px[i], g = px[i + 1], b = px[i + 2], max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    let hue = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    hue = Math.min(15, Math.floor((hue / 6) * 16));
    h[hue * 9 + Math.min(2, Math.floor((max ? d / max : 0) * 2.999)) * 3 + Math.min(2, Math.floor((max / 256) * 3))]++; n++;
  }
  return h.map((v) => Math.sqrt(v / n));
}
type Job = { id: number; model?: ArrayBuffer; image?: ImageData };
// One at a time: the engine refuses to start a second run while one is going.
let line: Promise<void> = Promise.resolve();
self.onmessage = (e: MessageEvent<Job>) => { line = line.then(() => work(e.data)); };
async function work({ id, model, image }: Job) {
  try {
    if (model) { session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"] }); self.postMessage({ id, ok: true }); return; }
    const r = await session!.run({ [session!.inputNames[0]]: shape(image!.data) });
    const cls = (r[session!.outputNames[0]].data as Float32Array).slice(0, 384), len = Math.hypot(...cls), col = colours(image!.data);
    const out = new Uint8Array(528);
    for (let i = 0; i < 384; i++) out[i] = Math.max(-127, Math.min(127, Math.round((cls[i] / len) * 400))) & 255;
    for (let i = 0; i < 144; i++) out[384 + i] = Math.round(col[i] * 255);
    self.postMessage({ id, vec: out });
  } catch (err) { self.postMessage({ id, error: String(err) }); }
}
