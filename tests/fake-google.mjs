// Runs the exact Apps Script the app hands out, inside a sandbox with stand-ins for Google's objects.
// Like the real thing: writes outside the grid fail, tabs go by id, one bad request rejects the whole batch,
// and the reply arrives through a redirect.
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import vm from "node:vm";
export function fakeGoogle() {
  const g = { sheets: new Map([[0, { title: "Sheet1", rows: 1000, cells: [] }]]), ai: [], fail: 0, dropReply: 0, script: null, service: true, open: true, replies: new Map() };
  const Sheets = { Spreadsheets: {
    get: () => ({ properties: { title: "Test Sheet" }, sheets: [...g.sheets].map(([sheetId, s]) => ({ properties: { sheetId, title: s.title, gridProperties: { rowCount: s.rows } } })) }),
    batchUpdate({ requests }) {
      const next = structuredClone(g.sheets);
      for (const r of JSON.parse(JSON.stringify(requests))) {
        if (r.addSheet) { const p = r.addSheet.properties; if (next.has(p.sheetId)) throw new Error("dup tab"); next.set(p.sheetId, { title: p.title, rows: p.gridProperties.rowCount, cells: [] }); }
        else if (r.appendDimension) next.get(r.appendDimension.sheetId).rows += r.appendDimension.length;
        else if (r.updateCells?.range) next.get(r.updateCells.range.sheetId).cells = [];
        else if (r.updateCells) { const { sheetId, rowIndex } = r.updateCells.start, s = next.get(sheetId);
          r.updateCells.rows.forEach((row, i) => { if (rowIndex + i >= s.rows) throw new Error("outside grid"); s.cells[rowIndex + i] = row.values.map((v) => v.userEnteredValue.stringValue ?? v.userEnteredValue.numberValue); }); }
        else if (!r.repeatCell && !r.updateDimensionProperties) throw new Error("unknown request");
      }
      g.sheets = next;
    } } };
  const run = (contents) => {
    const box = { JSON, Math, Date, String, SpreadsheetApp: { getActiveSpreadsheet: () => ({ getId: () => "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789" }) },
      Utilities: { Charset: { UTF_8: 1 }, computeHmacSha256Signature: (v, k) => createHmac("sha256", k).update(v, "utf8").digest(), base64Encode: (b) => Buffer.from(b).toString("base64") },
      ContentService: { MimeType: { JSON: 1 }, createTextOutput: (t) => ({ t, setMimeType() { return this; } }) }, ...(g.service ? { Sheets } : {}) };
    vm.createContext(box); vm.runInContext(g.script, box); return box.doPost({ postData: { contents } }).t;
  };
  const server = createServer(async (req, res) => {
    let b = ""; for await (const c of req) b += c;
    if (req.url === "/ai") { const a = g.ai.shift(); res.writeHead(a === undefined ? 500 : 200); return res.end(JSON.stringify(typeof a === "string" ? { choices: [{ message: { content: a } }] } : { errors: 1 })); }
    if (req.method === "GET") { const x = g.replies.get(req.url); res.writeHead(x ? 200 : 404, { "Content-Type": "application/json" }); return res.end(x ?? ""); }
    if (!g.open) { res.writeHead(401, { "Content-Type": "text/html" }); return res.end("<html>Sign in</html>"); }
    if (g.fail > 0) { g.fail--; res.writeHead(500, { "Content-Type": "text/html" }); return res.end("<html>Error</html>"); }
    const writes = JSON.parse(JSON.parse(b).body).requests?.length, out = run(b);
    if (writes && g.dropReply > 0) { g.dropReply--; return req.socket.destroy(); } // applied, but the reply never arrives
    const at = `/echo/${g.replies.size}`; g.replies.set(at, out); res.writeHead(302, { Location: at }); res.end();
  });
  return new Promise((r) => server.listen(8799, "127.0.0.1", () => r({ g, run, close: () => server.close(), rows: (id) => g.sheets.get(id)?.cells ?? [] })));
}
