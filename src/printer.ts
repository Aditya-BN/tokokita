import { signal } from "@preact/signals";
import type { Row } from "./receipt";
import { ApiError, load, store } from "./store";

export type PrinterSetup = { paper: 58 | 80; method: "dialog" | "ble" | "serial"; auto: boolean };
export const printer = signal<PrinterSetup>(load("printer", { paper: 58, method: "dialog", auto: false }));
export const setPrinter = (p: Partial<PrinterSetup>) => { printer.value = { ...printer.value, ...p }; store("printer", printer.value); };
export const connected = signal("");
export const canBle = "bluetooth" in navigator, canSerial = "serial" in navigator;

// ---- ESC/POS, the command set nearly every thermal receipt printer understands ----
const clean = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7e]/g, "?");
function wrap(s: string, w: number) {
  const out: string[] = [];
  let line = "";
  for (let word of s.split(" ")) {
    while (word.length > w) { if (line) { out.push(line); line = ""; } out.push(word.slice(0, w)); word = word.slice(w); }
    if (line && line.length + 1 + word.length > w) { out.push(line); line = word; } else line = line ? `${line} ${word}` : word || line;
  }
  return line || !out.length ? [...out, line] : out;
}
export function escpos(rows: Row[], paper: 58 | 80): Uint8Array {
  const width = paper === 58 ? 32 : 48, out: number[] = [0x1b, 0x40];
  const text = (s: string) => { for (const c of clean(s)) out.push(c.charCodeAt(0)); out.push(0x0a); };
  for (const r of rows) {
    if (r.rule) { text("-".repeat(width)); continue; }
    out.push(0x1b, 0x61, r.c ? 1 : 0, 0x1b, 0x45, r.b ? 1 : 0, 0x1d, 0x21, r.big ? 0x01 : 0x00); // align, bold, double height
    const indent = /^ */.exec(r.l)![0];
    if (r.r) {
      const right = clean(r.r), room = Math.max(4, width - right.length - 1), left = wrap(clean(r.l).trim(), room - indent.length).map((x) => indent + x);
      left.slice(0, -1).forEach(text);
      const last = left[left.length - 1];
      text(last + " ".repeat(Math.max(1, width - last.length - right.length)) + right);
    } else wrap(clean(r.l).trim(), width).forEach(text);
  }
  out.push(0x1b, 0x61, 0, 0x1b, 0x45, 0, 0x1d, 0x21, 0, 0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00); // feed and cut
  return new Uint8Array(out);
}

let send: ((b: Uint8Array) => Promise<void>) | null = null;
// Services used by common low-cost Bluetooth printers.
const SERVICES = ["000018f0-0000-1000-8000-00805f9b34fb", "0000ff00-0000-1000-8000-00805f9b34fb", "0000ffe0-0000-1000-8000-00805f9b34fb", "0000fee7-0000-1000-8000-00805f9b34fb", "49535343-fe7d-4ae5-8fa9-9fafd205e455", "e7810a71-73ae-499d-8c15-faa9aef0c3f2"];

export async function connectPrinter() {
  const nav = navigator as any;
  if (printer.value.method === "ble") {
    const dev = await nav.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: SERVICES }).catch(() => { throw new ApiError("cancelled", 0); });
    const open = async () => {
      const g = await dev.gatt.connect();
      for (const s of await g.getPrimaryServices()) for (const ch of await s.getCharacteristics())
        if (ch.properties.writeWithoutResponse || ch.properties.write) return ch;
      throw new Error("no writable characteristic");
    };
    let ch = await open();
    dev.addEventListener("gattserverdisconnected", () => { ch = null; });
    send = async (b) => {
      ch ??= await open();
      for (let i = 0; i < b.length; i += 100) {
        const part = b.slice(i, i + 100);
        if (ch.properties.writeWithoutResponse) { await ch.writeValueWithoutResponse(part); await new Promise((r) => setTimeout(r, 25)); } else await ch.writeValueWithResponse(part);
      }
    };
    connected.value = dev.name || "Bluetooth";
  } else {
    const port = await nav.serial.requestPort().catch(() => { throw new ApiError("cancelled", 0); });
    await port.open({ baudRate: 9600 });
    send = async (b) => { const w = port.writable.getWriter(); try { await w.write(b); } finally { w.releaseLock(); } };
    connected.value = "USB/COM";
  }
}
export async function directPrint(rows: Row[]) {
  if (!send) await connectPrinter();
  try { await send!(escpos(rows, printer.value.paper)); } catch (e) {
    console.error(e); send = null; connected.value = ""; throw new ApiError("printer", 0);
  }
}
