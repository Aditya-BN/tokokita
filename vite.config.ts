import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import preact from "@preact/preset-vite";
import { defineConfig, type Plugin } from "vite";

/** Writes the service worker last, with the exact list of built files. */
const offline = (): Plugin => ({
  name: "nota-offline", apply: "build",
  closeBundle() {
    // The recogniser loads its engine from /ai, so this second copy would only waste space.
    for (const f of readdirSync("dist/assets")) if (f.startsWith("ort-wasm")) rmSync(`dist/assets/${f}`);
    const files = ["/", "/manifest.webmanifest", "/icon-192.png", ...readdirSync("dist/assets").filter((f) => !/(vietnamese|latin-ext|cyrillic)/.test(f)).map((f) => `/assets/${f}`)];
    const h = createHash("sha256").update(readFileSync("dist/index.html")).update(files.join()).digest("hex").slice(0, 12);
    writeFileSync("dist/sw.js", readFileSync("src/sw.js", "utf8").replace("__VERSION__", `nota-${h}`).replace("__FILES__", JSON.stringify(files)));
  },
});
export default defineConfig({ plugins: [preact(), offline()], build: { target: "es2022", assetsInlineLimit: 0 } });
