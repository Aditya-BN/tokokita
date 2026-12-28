import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type AuthenticatorTransport, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { Role } from "../shared/types";
import {
  audit, bad, body, cookie, cookies, Fail, hub, isConstraint, json, oneOf, publicSettings, putSetting, sameSecret, seal, settings,
  sha, str, token, unb64u, b64u, unseal, uuid, type C, type Env, type Me,
} from "./lib";

const CHALLENGE_TTL = 5 * 60_000;
const IDLE = 45 * 60_000;
const ABSOLUTE = 12 * 3600_000;
export const FRESH = 10 * 60_000;

type Pending = { ch: string; p: "login" | "reauth" | "enroll"; uid?: string; kind?: EnrollKind; th?: string; name?: string; store?: string };
type EnrollKind = "setup" | "invite" | "recovery";
type CredRow = { id: string; user_id: string; public_key: string; counter: number; transports: string; name: string; role: Role; active: number };

export async function limit(c: C) {
  if (!c.env.AUTH_LIMIT) return;
  const { success } = await c.env.AUTH_LIMIT.limit({ key: c.req.headers.get("CF-Connecting-IP") ?? "local" });
  if (!success) throw new Fail(429, "slow_down");
}

async function takePending(c: C, want: Pending["p"]) {
  const p = await unseal<Pending>(c.env, "challenge", cookies(c.req)["__Host-nota-c"]);
  if (!p || p.p !== want) throw new Fail(400, "expired");
  return p;
}
/** Fails the surrounding batch if this challenge was already answered once. */
const spend = async (env: Env, ch: string, exp: number) =>
  env.DB.prepare("INSERT INTO used_challenges(hash,expires_at) VALUES(?,?)").bind(await sha(ch), exp);
const spent = (e: unknown) => String(e).includes("used_challenges.hash");

async function openSession(c: C, user: Me, credId: string) {
  const id = token(), key = token(), now = Date.now();
  const stmt = c.env.DB.prepare(
    "INSERT INTO sessions(id_hash,key_hash,user_id,cred_id,created_at,last_seen,auth_at,expires_at) VALUES(?1,?2,?3,?4,?5,?5,?5,?6)",
  ).bind(await sha(id), await sha(key), user.id, credId, now, now + ABSOLUTE);
  // The cookie is out of reach of scripts; the key lives only in the open tab. A request needs both, so a
  // forged cross-site request fails, and reopening the app always means a new fingerprint or face check.
  return { stmt, cookie: cookie("nota", id), key };
}

export async function authenticate(c: C): Promise<{ me: Me; session: C["session"] }> {
  const id = cookies(c.req)["__Host-nota"], key = c.req.headers.get("X-Nota-Key");
  if (!id || !key) throw new Fail(401, "locked");
  const row = await c.env.DB.prepare(
    `SELECT s.id_hash, s.key_hash, s.cred_id, s.last_seen, s.auth_at, s.expires_at, u.id, u.name, u.role, u.active
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?`,
  ).bind(await sha(id)).first<{ id_hash: string; key_hash: string; cred_id: string; last_seen: number; auth_at: number; expires_at: number; id: string; name: string; role: Role; active: number }>();
  const now = Date.now();
  if (!row || !row.active || row.expires_at < now || row.last_seen < now - IDLE || !(await sameSecret(row.key_hash, await sha(key))))
    throw new Fail(401, "locked");
  if (row.last_seen < now - 60_000)
    c.ctx.waitUntil(c.env.DB.prepare("UPDATE sessions SET last_seen=? WHERE id_hash=?").bind(now, row.id_hash).run());
  return { me: { id: row.id, name: row.name, role: row.role }, session: { idHash: row.id_hash, authAt: row.auth_at, credId: row.cred_id } };
}

export async function status(c: C) {
  const row = await c.env.DB.prepare("SELECT 1 AS x FROM meta WHERE key='setup_done'").first();
  return json({ ready: !!row });
}

export async function loginOptions(c: C) {
  await limit(c);
  const o = await generateAuthenticationOptions({ rpID: c.url.hostname, userVerification: "required", timeout: CHALLENGE_TTL });
  return json(o, 200, [cookie("nota-c", await seal(c.env, "challenge", { ch: o.challenge, p: "login" } satisfies Pending, CHALLENGE_TTL), 300)]);
}

async function checkAssertion(c: C, p: Pending, res: AuthenticationResponseJSON) {
  if (typeof res?.id !== "string" || res.id.length > 1400) throw bad("response");
  const cred = await c.env.DB.prepare(
    "SELECT c.*, u.name, u.role, u.active FROM credentials c JOIN users u ON u.id=c.user_id WHERE c.id=?",
  ).bind(res.id).first<CredRow>();
  if (!cred || !cred.active) throw new Fail(401, "unknown_device");
  const v = await verifyAuthenticationResponse({
    response: res, expectedChallenge: p.ch, expectedOrigin: c.url.origin, expectedRPID: c.url.hostname, requireUserVerification: true,
    credential: { id: cred.id, publicKey: unb64u(cred.public_key), counter: cred.counter, transports: JSON.parse(cred.transports) },
  }).catch(() => null);
  if (!v?.verified) throw new Fail(401, "not_verified");
  return { cred, counter: v.authenticationInfo.newCounter };
}
const markUsed = (env: Env, id: string, counter: number) =>
  env.DB.prepare("UPDATE credentials SET counter=?, last_used_at=? WHERE id=?").bind(counter, Date.now(), id);

async function welcome(c: C, me: Me, credId: string, key: string) {
  const s = await settings(c.env);
  return { key, user: me, credId, settings: publicSettings(s), sheets: !!s.sheet_id };
}

export async function loginVerify(c: C) {
  await limit(c);
  const p = await takePending(c, "login");
  const { cred, counter } = await checkAssertion(c, p, (await body(c.req)).response as AuthenticationResponseJSON);
  const me: Me = { id: cred.user_id, name: cred.name, role: cred.role };
  const s = await openSession(c, me, cred.id), codes = await firstCodes(c.env, me);
  try {
    await c.env.DB.batch([await spend(c.env, p.ch, p.exp), markUsed(c.env, cred.id, counter), s.stmt, ...(codes ? await saveCodes(c.env, me.id, codes) : [])]);
  } catch (e) { throw spent(e) ? new Fail(400, "expired") : e; }
  return json({ ...(await welcome(c, me, cred.id, s.key)), codes }, 200, [s.cookie, cookie("nota-c", "", 0)]);
}

export async function reauthOptions(c: C) {
  const { results } = await c.env.DB.prepare("SELECT id, transports FROM credentials WHERE user_id=?").bind(c.me.id).all<{ id: string; transports: string }>();
  const o = await generateAuthenticationOptions({
    rpID: c.url.hostname, userVerification: "required", timeout: CHALLENGE_TTL,
    allowCredentials: results.map((r) => ({ id: r.id, transports: JSON.parse(r.transports) })),
  });
  return json(o, 200, [cookie("nota-c", await seal(c.env, "challenge", { ch: o.challenge, p: "reauth", uid: c.me.id } satisfies Pending, CHALLENGE_TTL), 300)]);
}
export async function reauthVerify(c: C) {
  const p = await takePending(c, "reauth");
  const { cred, counter } = await checkAssertion(c, p, (await body(c.req)).response as AuthenticationResponseJSON);
  if (cred.user_id !== c.me.id || p.uid !== c.me.id) throw new Fail(403, "forbidden");
  try {
    await c.env.DB.batch([
      await spend(c.env, p.ch, p.exp), markUsed(c.env, cred.id, counter),
      c.env.DB.prepare("UPDATE sessions SET auth_at=? WHERE id_hash=?").bind(Date.now(), c.session.idHash),
    ]);
  } catch (e) { throw spent(e) ? new Fail(400, "expired") : e; }
  return json({ ok: true }, 200, [cookie("nota-c", "", 0)]);
}

export async function logout(c: C) {
  await c.env.DB.prepare("DELETE FROM sessions WHERE id_hash=?").bind(c.session.idHash).run();
  return json({ ok: true }, 200, [cookie("nota", "", 0)]);
}

// ---- adding a passkey: first owner, invited person or device, or a recovery code ----
async function enrollee(c: C, kind: EnrollKind, secret: string) {
  if (kind === "setup") {
    const done = await c.env.DB.prepare("SELECT 1 AS x FROM meta WHERE key='setup_done'").first();
    if (done) throw new Fail(409, "already_set_up");
    if (!c.env.SETUP_TOKEN || !(await sameSecret(secret, c.env.SETUP_TOKEN))) throw new Fail(403, "bad_link");
    return null;
  }
  const h = await sha(kind === "recovery" ? secret.toUpperCase().replace(/[^A-Z2-7]/g, "") : secret);
  const row = kind === "invite"
    ? await c.env.DB.prepare("SELECT u.id,u.name,u.role FROM invites i JOIN users u ON u.id=i.user_id WHERE i.token_hash=? AND i.used_at IS NULL AND i.expires_at>? AND u.active=1").bind(h, Date.now()).first<Me>()
    : await c.env.DB.prepare("SELECT u.id,u.name,u.role FROM recovery_codes r JOIN users u ON u.id=r.user_id WHERE r.code_hash=? AND r.used_at IS NULL AND u.active=1").bind(h).first<Me>();
  if (!row) throw new Fail(403, kind === "invite" ? "bad_link" : "bad_code");
  return { user: row, hash: h };
}

export async function enrollOptions(c: C) {
  await limit(c);
  const b = await body(c.req);
  const kind = oneOf(b.kind, "kind", ["setup", "invite", "recovery"] as const);
  const found = await enrollee(c, kind, str(b.token, "token", 200, 8));
  const uid = found?.user.id ?? crypto.randomUUID();
  const name = found?.user.name ?? str(b.name, "name", 60, 1);
  const store = found ? undefined : str(b.store, "store", 60, 1);
  const { results } = await c.env.DB.prepare("SELECT id, transports FROM credentials WHERE user_id=?").bind(uid).all<{ id: string; transports: string }>();
  const o = await generateRegistrationOptions({
    rpName: "Nota Kasir", rpID: c.url.hostname, userName: name, userDisplayName: name,
    userID: new TextEncoder().encode(uid), attestationType: "none", timeout: CHALLENGE_TTL,
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    excludeCredentials: results.map((r) => ({ id: r.id, transports: JSON.parse(r.transports) as AuthenticatorTransport[] })),
  });
  const pending: Pending = { ch: o.challenge, p: "enroll", uid, kind, th: found?.hash, name, store };
  return json({ options: o, name }, 200, [cookie("nota-c", await seal(c.env, "challenge", pending, CHALLENGE_TTL), 300)]);
}

export function recoveryCodes() {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  return Array.from({ length: 8 }, () => {
    const raw = Array.from(crypto.getRandomValues(new Uint8Array(24)), (x) => A[x & 31]).join(""); // 120 bits
    return raw.match(/.{4}/g)!.join("-");
  });
}
const saveCodes = async (env: Env, uid: string, codes: string[]) => [
  env.DB.prepare("DELETE FROM recovery_codes WHERE user_id=?").bind(uid),
  ...(await Promise.all(codes.map(async (code) =>
    env.DB.prepare("INSERT INTO recovery_codes(code_hash,user_id) VALUES(?,?)").bind(await sha(code.replace(/-/g, "")), uid)))),
];
/** Every owner needs a way back in. Someone who became one later gets their codes at the next sign-in. */
const firstCodes = async (env: Env, me: Me) =>
  me.role === "owner" && !(await env.DB.prepare("SELECT 1 AS x FROM recovery_codes WHERE user_id=?").bind(me.id).first()) ? recoveryCodes() : undefined;

export async function enrollVerify(c: C) {
  await limit(c);
  const p = await takePending(c, "enroll");
  const b = await body(c.req);
  const v = await verifyRegistrationResponse({
    response: b.response as RegistrationResponseJSON, expectedChallenge: p.ch, expectedOrigin: c.url.origin,
    expectedRPID: c.url.hostname, requireUserVerification: true,
  }).catch(() => null);
  if (!v?.verified || !v.registrationInfo) throw new Fail(401, "not_verified");
  const { credential, credentialBackedUp } = v.registrationInfo;
  const uid = p.uid!, now = Date.now(), db = c.env.DB;
  const label = str(b.label, "label", 60) || "Device";
  const stmts = [await spend(c.env, p.ch, p.exp)];
  let codes: string[] | undefined, me: Me;
  const mustHaveChanged = db.prepare("INSERT INTO tx_guard(ok) SELECT 0 WHERE changes()<>1");
  if (p.kind === "setup") {
    me = { id: uid, name: p.name!, role: "owner" };
    codes = recoveryCodes();
    stmts.push(
      db.prepare("INSERT INTO meta(key,value) VALUES('setup_done','1')"),
      db.prepare("INSERT INTO users(id,name,role,created_at) VALUES(?,?,'owner',?)").bind(uid, p.name!, now),
      putSetting(c.env, "store_name", p.store),
      ...(await saveCodes(c.env, uid, codes)),
    );
  } else {
    const u = await db.prepare("SELECT id,name,role FROM users WHERE id=? AND active=1").bind(uid).first<Me>();
    if (!u) throw new Fail(403, "bad_link");
    me = u;
    codes = await firstCodes(c.env, me);
    if (codes) stmts.push(...(await saveCodes(c.env, uid, codes)));
    stmts.push(
      p.kind === "invite"
        ? db.prepare("UPDATE invites SET used_at=?1 WHERE token_hash=?2 AND used_at IS NULL AND expires_at>?1").bind(now, p.th!)
        : db.prepare("UPDATE recovery_codes SET used_at=? WHERE code_hash=? AND used_at IS NULL").bind(now, p.th!),
      mustHaveChanged,
    );
    // A recovery code means a device is lost, so end every session that device may still hold.
    if (p.kind === "recovery") stmts.push(db.prepare("DELETE FROM sessions WHERE user_id=?").bind(uid));
  }
  stmts.push(
    db.prepare("INSERT INTO credentials(id,user_id,public_key,counter,transports,label,synced,created_at,last_used_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?8)")
      .bind(credential.id, uid, b64u(credential.publicKey), credential.counter, JSON.stringify(credential.transports ?? []), label, credentialBackedUp ? 1 : 0, now),
    audit(c.env, me.name, `device.${p.kind}`, label),
  );
  const s = await openSession(c, me, credential.id);
  stmts.push(s.stmt);
  try { await db.batch(stmts); } catch (e) {
    if (String(e).includes("constraint")) throw new Fail(409, "bad_link");
    throw e;
  }
  if (p.kind === "recovery") c.ctx.waitUntil(hub(c.env).kick(uid));
  return json({ ...(await welcome(c, me, credential.id, s.key)), codes }, 200, [s.cookie, cookie("nota-c", "", 0)]);
}

export async function newCodes(c: C) {
  const codes = recoveryCodes();
  await c.env.DB.batch([...(await saveCodes(c.env, c.me.id, codes)), audit(c.env, c.me.name, "recovery.new")]);
  return json({ codes });
}

// ---- people and devices ----
/**
 * Runs a change to people, but only if whoever asked is still an owner at that very moment. Nobody can change their own
 * account, so an owner always remains, even when two of them remove each other at the same time: the second one fails.
 */
async function asOwner(c: C, stmts: D1PreparedStatement[]) {
  const still = c.env.DB.prepare("INSERT INTO tx_guard(ok) SELECT 0 WHERE NOT EXISTS(SELECT 1 FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id_hash=? AND u.role='owner' AND u.active=1)").bind(c.session.idHash);
  try { await c.env.DB.batch([still, ...stmts]); } catch (e) { throw isConstraint(e, "ok = 1") ? new Fail(401, "locked") : e; }
}
/** Ends a person's sessions and every unused invitation for them or made by them. */
const signOut = (env: Env, uid: string) => [
  env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(uid),
  env.DB.prepare("DELETE FROM invites WHERE (user_id=?1 OR created_by=?1) AND used_at IS NULL").bind(uid),
];
/** Someone else in the shop. */
async function other(c: C) {
  const uid = uuid(c.p.id, "id");
  if (uid === c.me.id) throw new Fail(409, "own_account");
  const u = await c.env.DB.prepare("SELECT name, role, active FROM users WHERE id=?").bind(uid).first<{ name: string; role: Role; active: number }>();
  if (!u) throw new Fail(404, "not_found");
  return { ...u, id: uid };
}
const ROLES = ["owner", "cashier"] as const;
async function invite(c: C, uid: string) {
  const t = token(24);
  const expires = Date.now() + 24 * 3600_000;
  return {
    stmt: c.env.DB.prepare("INSERT INTO invites(token_hash,user_id,created_by,expires_at) VALUES(?,?,?,?)").bind(await sha(t), uid, c.me.id, expires),
    // After the # so the token never reaches a server log.
    out: { link: `${c.url.origin}/#join=${t}`, expires },
  };
}
export async function people(c: C) {
  const [u, d] = await c.env.DB.batch<Record<string, unknown>>([
    c.env.DB.prepare("SELECT id,name,role,active,created_at FROM users ORDER BY role DESC, name"),
    c.env.DB.prepare("SELECT id,user_id,label,synced,created_at,last_used_at FROM credentials ORDER BY created_at"),
  ]);
  return json({ users: u.results.map((x) => ({ ...x, devices: d.results.filter((y) => y.user_id === x.id) })), current: c.session.credId });
}
export async function addPerson(c: C) {
  const b = await body(c.req);
  const name = str(b.name, "name", 60, 1), role = b.role === undefined ? "cashier" : oneOf(b.role, "role", ROLES), id = crypto.randomUUID();
  const i = await invite(c, id);
  await asOwner(c, [
    c.env.DB.prepare("INSERT INTO users(id,name,role,created_at) VALUES(?,?,?,?)").bind(id, name, role, Date.now()),
    i.stmt, audit(c.env, c.me.name, role === "owner" ? "owner.add" : "staff.add", name),
  ]);
  return json(i.out);
}
export async function inviteDevice(c: C) {
  // Cashiers can add a device only through an owner; an owner can do it for anyone.
  const uid = uuid(c.p.id, "id");
  const u = await c.env.DB.prepare("SELECT name FROM users WHERE id=? AND active=1").bind(uid).first<{ name: string }>();
  if (!u) throw new Fail(404, "not_found");
  const i = await invite(c, uid);
  await asOwner(c, [i.stmt, audit(c.env, c.me.name, "device.invite", u.name)]);
  return json(i.out);
}
export async function setActive(c: C) {
  const active = (await body(c.req)).active === true ? 1 : 0, u = await other(c);
  await asOwner(c, [
    c.env.DB.prepare("UPDATE users SET active=? WHERE id=?").bind(active, u.id),
    ...signOut(c.env, u.id),
    audit(c.env, c.me.name, `${u.role === "owner" ? "owner" : "staff"}.${active ? "enable" : "disable"}`, u.name),
  ]);
  c.ctx.waitUntil(hub(c.env).kick(u.id));
  return json({ ok: true });
}
/** Makes a cashier an owner, or the other way round. They sign in again, so their screen fits the new role. */
export async function setRole(c: C) {
  const role = oneOf((await body(c.req)).role, "role", ROLES), u = await other(c);
  if (!u.active) throw new Fail(404, "not_found");
  if (u.role === role) return json({ ok: true });
  await asOwner(c, [
    c.env.DB.prepare("UPDATE users SET role=? WHERE id=?").bind(role, u.id),
    ...signOut(c.env, u.id),
    // Cashiers add devices only through an owner, so they keep no codes. A new owner gets theirs at sign-in.
    c.env.DB.prepare("DELETE FROM recovery_codes WHERE user_id=?").bind(u.id),
    audit(c.env, c.me.name, role === "owner" ? "owner.promote" : "owner.demote", u.name),
  ]);
  c.ctx.waitUntil(hub(c.env).kick(u.id));
  return json({ ok: true });
}
export async function removeDevice(c: C) {
  const id = str(c.p.id, "id", 1400, 1);
  if (id === c.session.credId) throw new Fail(409, "current_device");
  const d = await c.env.DB.prepare("SELECT c.label, c.user_id, u.name FROM credentials c JOIN users u ON u.id=c.user_id WHERE c.id=?").bind(id).first<{ label: string; user_id: string; name: string }>();
  if (!d) throw new Fail(404, "not_found");
  await asOwner(c, [
    c.env.DB.prepare("DELETE FROM sessions WHERE cred_id=?").bind(id),
    c.env.DB.prepare("DELETE FROM credentials WHERE id=?").bind(id),
    audit(c.env, c.me.name, "device.remove", `${d.name}: ${d.label}`),
  ]);
  c.ctx.waitUntil(hub(c.env).kick(d.user_id));
  return json({ ok: true });
}
