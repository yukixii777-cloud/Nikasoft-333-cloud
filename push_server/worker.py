"""One independently running scheduler with a durable SQLite outbox."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime
import fcntl
import json
import logging
import os
import time

from scripts.update_schedule import convert, download, find_export, parse_export
from .planner import SCHOOL_ZONE, changed_events, timed_events
from .settings import CLASS_NAME, GROUPS, decoded, quiet_at
from .store import connect, encode, enqueue, initialize
from .transport import deliver

LOG = logging.getLogger("scheduler")
SOURCE_INTERVAL = 300
MAX_STALE = 900


def update_source(now):
    url = find_export()
    with closing(connect()) as db:
        previous = db.execute("SELECT * FROM schedule_state WHERE id=1").fetchone()
        if previous and previous["export_url"] == url:
            with db:
                db.execute("UPDATE schedule_state SET checked_at=? WHERE id=1", (now,))
            return
        days = convert(parse_export(download(url)))
        with db:
            revision = previous["revision"] + 1 if previous else 1
            date = datetime.fromtimestamp(now, SCHOOL_ZONE)
            if previous:
                prior_days = json.loads(previous["days_json"])
                for group in GROUPS:
                    events = list(changed_events(prior_days, days, group, date, revision))
                    if not events:
                        continue
                    subscribers = db.execute(
                        "SELECT id,prefs_json FROM subscriptions WHERE class_name=? AND class_group=?", (CLASS_NAME, group)
                    )
                    for row in subscribers:
                        for day in {payload["route"].removeprefix("#week=") for _, _, payload in events}:
                            db.execute(
                                """UPDATE deliveries SET state='skipped' WHERE subscriber=? AND state='pending'
                                   AND kind IN ('reminder','end','morning','evening') AND event LIKE ?""",
                                (row["id"], "%:" + day + "%"),
                            )
                        prefs = json.loads(row["prefs_json"])
                        for key, kind, payload in events:
                            if prefs[kind] and not quiet_at(prefs, date.strftime("%H:%M")):
                                enqueue(db, row["id"], key, kind, payload, now, now + 240)
            db.execute("INSERT OR REPLACE INTO schedule_state VALUES (1,?,?,?,?)", (encode(days), url, now, revision))


def plan(now):
    with closing(connect()) as db, db:
        snapshot = db.execute("SELECT * FROM schedule_state WHERE id=1").fetchone()
        if not snapshot or now - snapshot["checked_at"] > MAX_STALE:
            return
        days = json.loads(snapshot["days_json"])
        school_now = datetime.fromtimestamp(now, SCHOOL_ZONE)
        events = {}
        for row in db.execute("SELECT id,class_group,prefs_json FROM subscriptions WHERE class_name=?", (CLASS_NAME,)):
            prefs = json.loads(row["prefs_json"])
            if quiet_at(prefs, school_now.strftime("%H:%M")):
                continue
            key = row["class_group"], row["prefs_json"]
            if key not in events:
                events[key] = list(timed_events(days, row["class_group"], prefs, school_now))
            for event, kind, payload, expires in events[key]:
                enqueue(db, row["id"], event, kind, payload, now, expires)


def claim(now):
    with closing(connect()) as db, db:
        db.execute("BEGIN IMMEDIATE")
        rows = db.execute(
            """SELECT d.*,s.push_json,s.prefs_json FROM deliveries d JOIN subscriptions s ON s.id=d.subscriber
               WHERE d.state='pending' AND d.next_at<=? AND d.expires_at>?
               ORDER BY d.next_at LIMIT 48""",
            (now, now),
        ).fetchall()
        db.executemany("UPDATE deliveries SET state='sending',attempts=attempts+1 WHERE subscriber=? AND event=?",
                       ((row["subscriber"], row["event"]) for row in rows))
        return rows


def send_one(row, send=deliver, wall_clock=time.time):
    now = int(wall_clock())
    prefs = json.loads(row["prefs_json"])
    kind = row["kind"]
    if now >= row["expires_at"] or (kind != "test" and (
        not prefs[kind] or quiet_at(prefs, datetime.fromtimestamp(now, SCHOOL_ZONE).strftime("%H:%M"))
    )):
        code = None
    else:
        code = send(json.loads(row["push_json"]), row["payload"], row["expires_at"] - now)
    with closing(connect()) as db, db:
        subscriber, event = row["subscriber"], row["event"]
        if code in (404, 410):
            db.execute("DELETE FROM subscriptions WHERE id=? AND push_json=?", (subscriber, row["push_json"]))
            db.execute("UPDATE deliveries SET state='failed' WHERE subscriber=? AND event=?", (subscriber, event))
            return
        if code is None:
            state, sent = "skipped", None
        elif 200 <= code < 300:
            state, sent = "sent", now
        elif code in (429, 500, 502, 503, 504) and row["attempts"] < 2:
            delay = 20 * (1 + row["attempts"])
            if now + delay < row["expires_at"]:
                db.execute("UPDATE deliveries SET state='pending',next_at=? WHERE subscriber=? AND event=?",
                           (now + delay, subscriber, event))
                return
            state, sent = "failed", None
        else:
            state, sent = "failed", None
        db.execute("UPDATE deliveries SET state=?,sent_at=? WHERE subscriber=? AND event=?",
                   (state, sent, subscriber, event))


def cleanup(now):
    with closing(connect()) as db, db:
        db.execute("DELETE FROM throttles WHERE expires_at<=?", (now,))
        db.execute("UPDATE deliveries SET state='expired' WHERE expires_at<=? AND state='pending'", (now,))
        db.execute("DELETE FROM deliveries WHERE expires_at<?", (now - 30 * 86400,))


def run():
    decoded(os.environ["VAPID_PRIVATE_KEY"], 32)
    decoded(os.environ["VAPID_PUBLIC_KEY"], 65)
    if not os.environ["VAPID_SUBJECT"].startswith(("mailto:", "https://")):
        raise ValueError("VAPID_SUBJECT requires a contact URI")
    initialize()
    minute, next_source, next_cleanup = -1, 0, 0
    source = None
    with open(os.environ.get("PUSH_DB", "push.sqlite3") + ".scheduler.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with closing(connect()) as db, db:
            # Delivery may already have reached the provider before a process died.
            db.execute("UPDATE deliveries SET state='unknown' WHERE state='sending'")
        with ThreadPoolExecutor(max_workers=1) as fetcher, ThreadPoolExecutor(max_workers=12) as sender:
            while True:
                now = int(time.time())
                try:
                    if source and source.done():
                        try:
                            source.result()
                        except Exception as error:
                            LOG.warning("School schedule check failed: %s", type(error).__name__)
                        source = None
                    if source is None and now >= next_source:
                        source = fetcher.submit(update_source, now)
                        next_source = now + SOURCE_INTERVAL
                    if now // 60 != minute:
                        plan(now)
                        minute = now // 60
                    if now >= next_cleanup:
                        cleanup(now)
                        next_cleanup = now + 3600
                    for _ in sender.map(send_one, claim(now)):
                        pass
                except Exception as error:
                    LOG.error("Scheduler cycle failed: %s", type(error).__name__)
                time.sleep(3)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    run()
