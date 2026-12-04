import { buildPushPayload, type PushSubscription } from "@block65/webcrypto-web-push";
import { CLASS, clockText, providerEndpoint, schoolClock, type Env } from "./model";
import { downloadExport, findExport, type Days } from "./nikasoft";
import { changedEvents, timedEvents, type Event } from "./planner";

const MAX_STALE = 900;
const BATCH_SIZE = 8;
type Snapshot = { days: string; export_url: string; school_day: string; checked_at: number; revision: number };
type Delivery = {
  subscriber: string; event: string; push_json: string | null;
  payload: string; expires_at: number; attempts: number;
};

const snapshotRow = (db: D1Database) => db.prepare("SELECT * FROM schedule_state WHERE id=1").first<Snapshot>();

function enqueue(db: D1Database, events: Event[], now: number, revision: number, checkedAt?: number): D1PreparedStatement {
  // Match groups and quiet hours in D1 without copying subscriber lists into the isolate.
  return db.prepare(`
    WITH events AS (
      SELECT value AS item FROM json_each(?)
    )
    INSERT OR IGNORE INTO deliveries(subscriber,event,kind,day,payload,settings_version,next_at,expires_at)
    SELECT s.id, item->>'key', item->>'kind', item->>'day', item->'payload', s.settings_version, ?, item->>'expires'
    FROM events e JOIN subscriptions s
      ON s.class_name=? AND s.class_group=e.item->>'group'
    WHERE EXISTS (SELECT 1 FROM schedule_state WHERE id=1 AND revision=? AND (? IS NULL OR checked_at=?))
      AND COALESCE(json_extract(s.prefs,'$.' || (e.item->>'kind')), 0)=1
      AND CASE e.item->>'kind'
        WHEN 'reminder' THEN s.prefs->>'lead'=e.item->>'setting'
        WHEN 'morning' THEN s.prefs->>'morningTime'=e.item->>'setting'
        WHEN 'evening' THEN s.prefs->>'eveningTime'=e.item->>'setting'
        ELSE 1 END
      AND (s.prefs->>'quiet'=0 OR CASE WHEN s.prefs->>'quietStart'<s.prefs->>'quietEnd'
        THEN NOT (? >= s.prefs->>'quietStart' AND ? < s.prefs->>'quietEnd')
        ELSE (? < s.prefs->>'quietStart' AND ? >= s.prefs->>'quietEnd') END)
      AND s.created_at <= ?
  `).bind(JSON.stringify(events), now, CLASS, revision, checkedAt ?? null, checkedAt ?? null,
    ...Array(4).fill(clockText(schoolClock(now).minute)), now);
}

export async function refreshSchedule(db: D1Database, now: number): Promise<void> {
  const old = await snapshotRow(db);
  if (old && now <= old.checked_at) return;
  const url = await findExport();
  const today = schoolClock(now).day;
  if (old?.export_url === url && old.school_day === today) {
    await db.prepare("UPDATE schedule_state SET checked_at=? WHERE checked_at<? AND revision=?").bind(now, now, old.revision).run();
    return;
  }
  const days = await downloadExport(url, now);
  const revision = (old?.revision ?? 0) + 1;
  const events = old ? changedEvents(JSON.parse(old.days) as Days, days, now, revision) : [];
  const statements = [db.prepare(`
    INSERT INTO schedule_state VALUES(1,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET days=excluded.days,export_url=excluded.export_url,school_day=excluded.school_day,
      checked_at=excluded.checked_at,revision=excluded.revision
    WHERE schedule_state.checked_at<excluded.checked_at AND schedule_state.revision=excluded.revision-1
  `).bind(JSON.stringify(days), url, today, now, revision)];
  if (events.length) {
    statements.push(db.prepare(`
      WITH changed AS (SELECT value AS item FROM json_each(?))
      UPDATE deliveries SET state='skipped' WHERE state='pending' AND kind!='test'
        AND EXISTS(SELECT 1 FROM schedule_state WHERE revision=? AND checked_at=?)
        AND EXISTS(SELECT 1 FROM changed JOIN subscriptions s ON s.id=deliveries.subscriber
                   WHERE changed.item->>'day'=deliveries.day AND changed.item->>'group'=s.class_group)
    `).bind(JSON.stringify(events), revision, now), enqueue(db, events, now, revision, now));
  }
  await db.batch(statements);
}

export async function plan(db: D1Database, minute: number, now: number): Promise<void> {
  if (now < minute || now - minute >= 60) return;
  const row = await snapshotRow(db);
  if (!row || now - row.checked_at > MAX_STALE) return;
  const events = timedEvents(JSON.parse(row.days) as Days, minute).filter(event => event.expires > now);
  if (events.length) await enqueue(db, events, now, row.revision).run();
}

export async function throttle(db: D1Database, limits: [key: string, span: number, max: number][], now: number): Promise<boolean> {
  const rows = await db.batch<{count: number}>(limits.map(([key, span, max]) => {
    const period = Math.floor(now / span);
    return db.prepare(`
      INSERT INTO throttles VALUES (?,1,?)
      ON CONFLICT(bucket) DO UPDATE SET count=min(count+1,?) WHERE count<=?
      RETURNING count
    `).bind(key + ":" + period, (period + 1) * span, max + 1, max);
  }));
  return rows.every((row, index) => (row.results[0]?.count ?? Infinity) <= limits[index][2]);
}

export function ready(env: Env): boolean {
  return /^[A-Za-z0-9_-]{87}$/.test(env.VAPID_PUBLIC_KEY ?? "") &&
    /^[A-Za-z0-9_-]{43}$/.test(env.VAPID_PRIVATE_KEY ?? "") &&
    /^(?:mailto:|https:\/\/)\S+$/.test(env.VAPID_SUBJECT ?? "");
}

async function send(env: Env, row: Delivery, ttl: number): Promise<number> {
  try {
    const subscription = JSON.parse(row.push_json!) as PushSubscription;
    const url = providerEndpoint(subscription.endpoint);
    const request = await buildPushPayload({ data: row.payload, options: { ttl } }, subscription, {
      subject: env.VAPID_SUBJECT!, publicKey: env.VAPID_PUBLIC_KEY!, privateKey: env.VAPID_PRIVATE_KEY!,
    });
    const response = await fetch(url, { ...request, redirect: "manual", signal: AbortSignal.timeout(8_000) });
    if (response.body) await response.body.cancel().catch(() => {});
    return response.status;
  } catch {
    // A timeout or transport failure might occur after the provider accepted the push.
    return 0;
  }
}

export async function deliver(env: Env, now: number, onlyDevice?: string): Promise<void> {
  if (!ready(env)) return;
  const filter = onlyDevice ? "AND d.subscriber=? AND d.kind='test'" : "";
  const localTime = clockText(schoolClock(now).minute);
  const args = [now, now, localTime, localTime, localTime, localTime, ...(onlyDevice ? [onlyDevice] : [])];
  const {results} = await env.DB.prepare(`
    UPDATE deliveries SET state='sending', attempts=attempts+1
    WHERE rowid IN (
      SELECT d.rowid FROM deliveries d JOIN subscriptions s ON s.id=d.subscriber
      WHERE d.state='pending' AND d.next_at<=? AND d.expires_at>?
      AND d.settings_version=s.settings_version
      AND (d.kind='test' OR s.prefs->>'quiet'=0 OR CASE WHEN s.prefs->>'quietStart'<s.prefs->>'quietEnd'
        THEN NOT (? >= s.prefs->>'quietStart' AND ? < s.prefs->>'quietEnd')
        ELSE (? < s.prefs->>'quietStart' AND ? >= s.prefs->>'quietEnd') END)
      ${filter} ORDER BY d.next_at LIMIT ${onlyDevice ? 1 : BATCH_SIZE}
    )
    RETURNING subscriber,event,payload,expires_at,attempts,
      (SELECT push_json FROM subscriptions WHERE id=deliveries.subscriber AND settings_version=deliveries.settings_version) AS push_json
  `).bind(...args).all<Delivery>();
  if (!results.length) return;
  const outcomes = await Promise.all(results.map(async row => {
    const ttl = row.expires_at - Math.max(now, Math.floor(Date.now() / 1000));
    return {row, status: ttl > 0 && row.push_json ? await send(env, row, ttl) : 0};
  }));
  const statements = outcomes.map(({row, status}) => {
    if (status === 404 || status === 410) {
      return env.DB.prepare("DELETE FROM subscriptions WHERE id=? AND push_json=?").bind(row.subscriber, row.push_json);
    }
    const sent = status >= 200 && status < 300;
    const next = Math.floor(Date.now() / 1000) + 45;
    const retry = [429, 500, 502, 503, 504].includes(status) && row.attempts < 2 && next < row.expires_at;
    return env.DB.prepare("UPDATE deliveries SET state=?,next_at=?,sent_at=? WHERE subscriber=? AND event=? AND state='sending'")
      .bind(sent ? "sent" : retry ? "pending" : "failed", retry ? next : now, sent ? now : null, row.subscriber, row.event);
  });
  await env.DB.batch(statements);
}

export async function clean(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM throttles WHERE expires_at<=?").bind(now),
    db.prepare("UPDATE deliveries SET state='expired' WHERE state='pending' AND expires_at<=?").bind(now),
    db.prepare("DELETE FROM deliveries WHERE expires_at<?").bind(now - 30 * 86400),
  ]);
}
