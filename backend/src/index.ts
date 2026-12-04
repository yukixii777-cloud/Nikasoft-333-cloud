import { CLASS, digest, GROUPS, preferences, readText, record, subscription, ZONE, type Env } from "./model";
import { clean, deliver, plan, ready, refreshSchedule, throttle } from "./queue";

const methods: Record<string, string[]> = {
  "/v1/config": ["GET"],
  "/v1/device": ["GET", "PUT", "DELETE"],
  "/v1/test": ["POST"],
};
type Identity = { id: string; hash: string };
type StoredDevice = { token_hash: string };

function json(body: unknown, status = 200): Response {
  return Response.json(body, {status, headers: {"Cache-Control": "no-store"}});
}

function error(status: number, detail: string): Response {
  return json({ error: detail }, status);
}

async function authenticate(request: Request): Promise<Identity | null> {
  const match = /^Bearer ([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(request.headers.get("Authorization") ?? "");
  return match ? { id: match[1], hash: await digest(match[2]) } : null;
}

function authenticated(device: StoredDevice, identity: Identity): boolean {
  // Compare fixed-length digests without returning on the first mismatch.
  let difference = 0;
  for (let i = 0; i < 64; i++) difference |= device.token_hash.charCodeAt(i) ^ identity.hash.charCodeAt(i);
  return difference === 0;
}

async function readDevice(request: Request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") ?? "")) throw new Error("Expected JSON");
  const body = record(JSON.parse(await readText(new Response(request.body, {headers: request.headers}), 8192)));
  if (body.className !== CLASS || !GROUPS.some(group => group === body.group)) throw new Error("Invalid class or group");
  return { group: body.group as string, prefs: JSON.stringify(preferences(body.preferences)), push: await subscription(body.subscription) };
}

async function api(request: Request, path: string, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (path === "/v1/config") {
    return ready(env) ? json({ publicKey: env.VAPID_PUBLIC_KEY, className: CLASS, timeZone: ZONE }) :
      error(503, "Push not configured");
  }
  const ident = await authenticate(request);
  if (!ident) return error(401, "Device credential required");
  const now = Math.floor(Date.now() / 1000);
  const stored = await env.DB.prepare("SELECT token_hash FROM subscriptions WHERE id=?").bind(ident.id).first<StoredDevice>();
  if (stored && !authenticated(stored, ident)) return error(401, "Invalid device credential");
  if (request.method === "GET") return json({active: Boolean(stored)});
  if (request.method === "DELETE") {
    if (stored) await env.DB.prepare("DELETE FROM subscriptions WHERE id=? AND token_hash=?").bind(ident.id, ident.hash).run();
    return new Response(null, {status: 204, headers: {"Cache-Control": "no-store"}});
  }
  if (!ready(env)) return error(503, "Push not configured");
  const address = request.headers.get("CF-Connecting-IP") ?? "local";

  if (path === "/v1/test") {
    if (!stored) return error(401, "Device is not registered");
    const ip = await digest(address);
    if (!await throttle(env.DB, [
      ["test:" + ident.id, 60, 1], ["test-hour:" + ident.id, 3600, 5], ["test-ip:" + ip, 60, 12],
    ], now)) return error(429, "Try again later");
    const payload = JSON.stringify({title: "Уведомления подключены", body: "Расписание 7 «И» · тестовое уведомление",
      route: "#settings", tag: "schedule-test"});
    const result = await env.DB.prepare(`
      INSERT OR IGNORE INTO deliveries(subscriber,event,kind,day,payload,settings_version,next_at,expires_at)
      SELECT id,?,'test','',?,settings_version,?,? FROM subscriptions WHERE id=? AND token_hash=?
    `).bind("test:" + now, payload, now, now + 120, ident.id, ident.hash).run();
    if (!result.meta.changes) return error(409, "Device changed");
    ctx.waitUntil(deliver(env, now, ident.id).catch(() => console.error("Immediate test delivery failed")));
    return json({queued: true}, 202);
  }

  let device: Awaited<ReturnType<typeof readDevice>>;
  try { device = await readDevice(request); }
  catch { return error(400, "Invalid subscription or settings"); }
  const limits: [string, number, number][] = [["save:" + ident.id, 60, 20]];
  if (!stored) {
    limits.push(["new-global", 60, 60], ["new-day", 86400, 1200], ["new-ip:" + await digest(address), 3600, 20]);
  }
  if (!await throttle(env.DB, limits, now)) return error(429, "Try again later");
  const push = JSON.stringify(device.push);
  try {
    const result = await env.DB.prepare(`
      INSERT INTO subscriptions(id,token_hash,endpoint,push_json,class_name,class_group,time_zone,prefs,created_at,active_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET endpoint=excluded.endpoint,push_json=excluded.push_json,
        class_group=excluded.class_group,prefs=excluded.prefs,active_at=excluded.active_at,
        settings_version=settings_version+(subscriptions.class_group!=excluded.class_group OR
          subscriptions.prefs!=excluded.prefs OR subscriptions.push_json!=excluded.push_json)
      WHERE subscriptions.token_hash=excluded.token_hash
    `).bind(ident.id, ident.hash, device.push.endpoint, push, CLASS, device.group, ZONE, device.prefs, now, now).run();
    if (!result.meta.changes) return error(401, "Invalid device credential");
  } catch (failure) {
    if (String(failure).includes("UNIQUE constraint failed: subscriptions.endpoint")) return error(409, "Endpoint already registered");
    throw failure;
  }
  return json({active: true});
}

function cors(response: Response, origin: string): Response {
  response.headers.set("Access-Control-Allow-Origin", origin);
  response.headers.set("Vary", "Origin");
  response.headers.set("Access-Control-Allow-Methods", "GET, PUT, DELETE, POST, OPTIONS");
  response.headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
  response.headers.set("Access-Control-Max-Age", "600");
  return response;
}

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path === "/health" && request.method === "GET") {
      try {
        const row = await env.DB.prepare("SELECT checked_at FROM schedule_state WHERE id=1").first<{checked_at: number}>();
        return json({ok: true, pushConfigured: ready(env), lastScheduleCheck: row?.checked_at ?? null});
      } catch { return error(503, "Database unavailable"); }
    }
    if (!Object.hasOwn(methods, path)) return error(404, "Not found");
    const origin = request.headers.get("Origin");
    if (!origin || origin !== env.SITE_ORIGIN) return error(403, "Origin not allowed");
    if (request.method === "OPTIONS") return cors(new Response(null, {status: 204}), origin);
    if (!methods[path].includes(request.method)) return cors(error(405, "Method not allowed"), origin);
    try {
      const allowed = await env.API_LIMIT.limit({key: request.headers.get("CF-Connecting-IP") ?? "local"});
      return cors(allowed.success ? await api(request, path, env, ctx) : error(429, "Try again later"), origin);
    } catch {
      console.error("Push API operation failed");
      return cors(error(503, "Service temporarily unavailable"), origin);
    }
  },

  async scheduled(controller, env) {
    const scheduled = Math.floor(controller.scheduledTime / 60_000) * 60;
    const clock = Math.floor(Date.now() / 1000);
    if (controller.cron === "*/5 * * * *") {
      await refreshSchedule(env.DB, clock);
      return;
    }
    if (controller.cron !== "* * * * *") return;
    await plan(env.DB, scheduled, clock);
    await deliver(env, Math.floor(Date.now() / 1000));
    if (scheduled % 3600 === 0) await clean(env.DB, clock);
  },
} satisfies ExportedHandler<Env>;
