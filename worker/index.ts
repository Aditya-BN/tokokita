import type { Role } from "../shared/types";
import * as auth from "./auth";
import * as backup from "./backup";
import { Fail, hub, json, seal, unseal, type C, type Env, type Me } from "./lib";
import * as office from "./office";
import * as products from "./products";
import * as sales from "./sales";
import * as vision from "./vision";
export { Hub } from "./hub";

type Handler = (c: C) => Promise<Response>;
/** who: "open" needs no sign-in. "fresh" also asks for a fingerprint or face check within the last 10 minutes. */
type Who = "open" | "any" | "owner" | "fresh";
const routes: [string, string, Who, Handler][] = [
  ["GET", "/api/status", "open", auth.status],
  ["POST", "/api/auth/options", "open", auth.loginOptions],
  ["POST", "/api/auth/verify", "open", auth.loginVerify],
  ["POST", "/api/enroll/options", "open", auth.enrollOptions],
  ["POST", "/api/enroll/verify", "open", auth.enrollVerify],
  ["POST", "/api/auth/again/options", "any", auth.reauthOptions],
  ["POST", "/api/auth/again/verify", "any", auth.reauthVerify],
  ["POST", "/api/auth/logout", "any", auth.logout],
  ["GET", "/api/me", "any", office.me],
  ["POST", "/api/live/ticket", "any", async (c) => json({ ticket: await seal(c.env, "live", c.me, 30_000) })],

  ["GET", "/api/products", "any", products.list],
  ["POST", "/api/products", "owner", products.create],
  ["POST", "/api/products/import", "owner", products.importRows],
  ["PUT", "/api/products/:id", "owner", products.update],
  ["GET", "/api/products/:id/photos", "owner", vision.photos],
  ["POST", "/api/products/:id/photos", "owner", vision.addPhoto],
  ["DELETE", "/api/photos/:key", "owner", vision.removePhoto],
  ["PUT", "/api/photos/:key/vec", "owner", vision.setVec],
  ["GET", "/api/vision", "any", vision.refs],
  ["POST", "/api/vision/learn", "owner", vision.learn],
  ["POST", "/api/read/:kind", "owner", vision.read],
  ["POST", "/api/stock", "owner", products.stock],
  ["POST", "/api/stock/delivery", "owner", vision.receive],
  ["GET", "/api/stock/moves", "owner", products.moves],

  ["POST", "/api/sales", "any", sales.create],
  ["GET", "/api/sales", "any", sales.list],
  ["GET", "/api/sales/:id", "any", sales.get],
  ["POST", "/api/sales/:id/void", "fresh", sales.cancel],
  ["GET", "/api/held", "any", sales.heldList],
  ["POST", "/api/held/:id/approve", "fresh", sales.heldApprove],
  ["POST", "/api/held/:id/reject", "fresh", sales.heldReject],

  ["GET", "/api/shift", "any", office.shift],
  ["POST", "/api/shift/open", "any", office.shiftOpen],
  ["POST", "/api/shift/cash", "any", office.cashMove],
  ["POST", "/api/shift/close", "any", office.shiftClose],

  ["GET", "/api/report", "owner", office.report],
  ["PUT", "/api/settings", "fresh", office.saveSettings],
  ["GET", "/api/people", "owner", auth.people],
  ["POST", "/api/people", "fresh", auth.addPerson],
  ["POST", "/api/people/:id/device", "fresh", auth.inviteDevice],
  ["POST", "/api/people/:id/active", "fresh", auth.setActive],
  ["POST", "/api/people/:id/role", "fresh", auth.setRole],
  ["DELETE", "/api/devices/:id", "fresh", auth.removeDevice],
  ["POST", "/api/recovery", "fresh", auth.newCodes],
  ["GET", "/api/audit", "owner", office.auditLog],
  ["POST", "/api/backup/stamp", "fresh", backup.begin],
  ["GET", "/api/backup/stamp", "fresh", backup.check],
  ["GET", "/api/backup/:table", "fresh", backup.page],
  ["POST", "/api/restore/:job/:n", "fresh", backup.part],
  ["POST", "/api/restore/:job", "fresh", backup.finish],
  ["GET", "/api/sheet", "owner", office.sheetStatus],
  ["POST", "/api/sheet", "fresh", office.sheetConnect],
  ["POST", "/api/sheet/script", "fresh", office.sheetScript],
  ["POST", "/api/sheet/rebuild", "fresh", office.sheetRebuild],
  ["DELETE", "/api/sheet", "fresh", office.sheetDisconnect],
];
const table = routes.map(([method, path, who, handler]) => ({
  method, who, handler, re: new RegExp(`^${path.replace(/:(\w+)/g, "(?<$1>[^/]+)")}$`),
}));

async function live(req: Request, env: Env, url: URL) {
  if (req.headers.get("Upgrade") !== "websocket") throw new Fail(426, "invalid");
  if (req.headers.get("Origin") !== url.origin) throw new Fail(403, "forbidden");
  const ticket = (req.headers.get("Sec-WebSocket-Protocol") ?? "").split(/,\s*/)[1];
  const who = await unseal<Me>(env, "live", ticket);
  if (!who) throw new Fail(401, "locked");
  return hub(env).fetch("https://hub/", {
    headers: { Upgrade: "websocket", "X-User": who.id, "X-Role": who.role satisfies Role, "X-Until": String(Date.now() + 12 * 3600_000) },
  });
}

async function handle(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname.startsWith("/photo/") && req.method === "GET") return vision.servePhoto(env, url.pathname.slice(7));
  if (url.pathname === "/api/live") return live(req, env, url);
  if (req.method !== "GET" && req.headers.get("Origin") !== url.origin) throw new Fail(403, "forbidden");
  for (const r of table) {
    const m = r.method === req.method && r.re.exec(url.pathname);
    if (!m) continue;
    const p: Record<string, string> = {};
    try { for (const [k, v] of Object.entries(m.groups ?? {})) p[k] = decodeURIComponent(v); } catch { throw new Fail(400, "invalid"); }
    const c = { req, env, ctx, url, p } as C;
    if (r.who !== "open") {
      Object.assign(c, await auth.authenticate(c));
      if (r.who !== "any" && c.me.role !== "owner") throw new Fail(403, "forbidden");
      if (r.who === "fresh" && c.session.authAt < Date.now() - auth.FRESH) throw new Fail(403, "confirm_again");
    }
    return r.handler(c);
  }
  throw new Fail(404, "not_found");
}

export default {
  async fetch(req, env, ctx) {
    try {
      return await handle(req, env, ctx);
    } catch (e) {
      if (e instanceof Fail) return json({ error: e.code, ...e.extra }, e.status);
      const id = crypto.randomUUID().slice(0, 8);
      console.error(JSON.stringify({ msg: "unhandled", id, path: new URL(req.url).pathname, error: String(e), stack: e instanceof Error ? e.stack : undefined }));
      return json({ error: "server", id }, 500);
    }
  },
  async scheduled(_event, env, ctx) {
    const now = Date.now();
    ctx.waitUntil(Promise.all([
      env.DB.batch([
        env.DB.prepare("DELETE FROM sessions WHERE expires_at<?").bind(now),
        env.DB.prepare("DELETE FROM product_prices WHERE until<?").bind(now - sales.OLD_PRICE),
        env.DB.prepare("DELETE FROM used_challenges WHERE expires_at<?").bind(now),
        env.DB.prepare("DELETE FROM counters WHERE name LIKE 'ai:%' AND name<?").bind(`ai:${new Date(now - 3 * 86400_000).toISOString().slice(0, 10)}`),
        env.DB.prepare("DELETE FROM invites WHERE expires_at<?").bind(now - 7 * 86400_000),
        env.DB.prepare("DELETE FROM restore_chunks WHERE created_at<?").bind(now - 86400_000),
      ]),
      hub(env).wake(false),
    ]));
  },
} satisfies ExportedHandler<Env>;
