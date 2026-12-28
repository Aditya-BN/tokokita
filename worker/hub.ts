import { DurableObject } from "cloudflare:workers";
import type { Role } from "../shared/types";
import { Fail, putSetting, type Env } from "./lib";
import { syncOnce } from "./sheets";

/** One per shop: passes live changes between open devices and runs the Google Sheets sync, one send at a time. */
export class Hub extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(req: Request) {
    const user = req.headers.get("X-User")!, role = req.headers.get("X-Role") as Role, until = Number(req.headers.get("X-Until"));
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [`user:${user}`]);
    server.serializeAttachment({ role, until });
    return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": "nota" } });
  }
  webSocketMessage() { /* devices only listen */ }
  webSocketClose(ws: WebSocket) { try { ws.close(); } catch { /* already gone */ } }

  async notify(events: { type: string; to?: Role; data?: unknown }[]) {
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as { role: Role; until: number };
      if (a.until < Date.now()) { ws.close(4001, "expired"); continue; }
      for (const { to, ...e } of events) if (!to || to === a.role) { try { ws.send(JSON.stringify(e)); } catch { /* closing */ } }
    }
    await this.wake(false);
  }
  kick(userId: string) { for (const ws of this.ctx.getWebSockets(`user:${userId}`)) ws.close(4001, "signed out"); }

  /** Wait a moment so a burst of sales becomes one call. */
  async wake(now: boolean) {
    const due = Date.now() + (now ? 0 : 1200), set = await this.ctx.storage.getAlarm();
    // While backing off after an error, leave the later alarm alone unless the owner asked.
    if (set === null || now) await this.ctx.storage.setAlarm(due);
  }

  async alarm() {
    try {
      const more = await syncOnce(this.env);
      await this.ctx.storage.delete("fails");
      if (more) await this.ctx.storage.setAlarm(Date.now() + 1500);
    } catch (e) {
      // Handled here rather than thrown: Cloudflare gives up after a few automatic retries, and this must not.
      const fails = ((await this.ctx.storage.get<number>("fails")) ?? 0) + 1;
      await this.ctx.storage.put("fails", fails);
      await this.ctx.storage.setAlarm(Date.now() + Math.min(15 * 60_000, 4000 * 2 ** Math.min(fails, 10)));
      console.error(JSON.stringify({ msg: "sheet sync failed", fails, error: String(e) }));
      await putSetting(this.env, "sheet_error", e instanceof Fail ? e.code : "google_error").run().catch(() => {});
    }
  }
}
