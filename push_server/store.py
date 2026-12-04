"""SQLite connections shared by the WSGI server and the scheduler."""
import json
import os
from pathlib import Path
import sqlite3

SCHEMA = Path(__file__).with_name("schema.sql")


def connect():
    location = os.environ.get("PUSH_DB", "push.sqlite3")
    db = sqlite3.connect(location, timeout=15)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def initialize():
    with connect() as db:
        db.executescript(SCHEMA.read_text(encoding="utf-8"))


def encode(data):
    return json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def limit(db, key, now, duration, maximum):
    bucket = f"{key}:{now // duration}"
    row = db.execute(
        """INSERT INTO throttles VALUES (?,1,?)
           ON CONFLICT(bucket) DO UPDATE SET count = count + 1 RETURNING count""",
        (bucket, (now // duration + 1) * duration),
    ).fetchone()
    return row[0] <= maximum


def enqueue(db, subscriber, key, kind, payload, now, expiry):
    db.execute(
        """INSERT OR IGNORE INTO deliveries(subscriber,event,kind,payload,next_at,expires_at)
           VALUES(?,?,?,?,?,?)""",
        (subscriber, key, kind, encode(payload), now, expiry),
    )
