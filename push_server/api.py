"""Authenticated per-device API. No accounts or recipient directory."""
from contextlib import closing
import hashlib
import hmac
import json
import os
import re
import time

from flask import Flask, abort, jsonify, request
from werkzeug.exceptions import HTTPException

from scripts.update_schedule import ZONE
from .settings import CLASS_NAME, GROUPS, decoded, preferences, subscription
from .store import connect, encode, initialize, limit, enqueue

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 8192
initialize()


@app.before_request
def check_origin():
    if request.path.startswith("/v1/"):
        origin = os.environ.get("SITE_ORIGIN")
        if not origin or request.headers.get("Origin") != origin:
            abort(403)


@app.after_request
def headers(response):
    origin = os.environ.get("SITE_ORIGIN")
    if origin and request.headers.get("Origin") == origin:
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Access-Control-Allow-Methods"] = "GET, PUT, DELETE, POST, OPTIONS"
        response.headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type"
        response.headers["Access-Control-Max-Age"] = "600"
    response.vary.add("Origin")
    response.headers["Cache-Control"] = "no-store"
    return response


@app.errorhandler(HTTPException)
def error(exc):
    return jsonify(error=exc.name), exc.code


@app.get("/health")
def health():
    return {"ok": True}


@app.get("/v1/config")
def config():
    key = os.environ.get("VAPID_PUBLIC_KEY", "")
    if not key:
        abort(503)
    return {"publicKey": key, "className": CLASS_NAME, "timeZone": ZONE}


def credentials():
    value = request.headers.get("Authorization", "")
    match = re.fullmatch(r"Bearer ([a-f0-9]{32})\.([a-f0-9]{64})", value)
    if not match:
        abort(401)
    device_id, token = match.groups()
    return device_id, hashlib.sha256(token.encode()).hexdigest()


def allowed(db, key, now, seconds, count):
    if not limit(db, key, now, seconds, count):
        db.commit()
        abort(429)


def network_limit(db, now):
    # The Docker setup exposes only Caddy, which overwrites this header.
    address = request.headers.get("X-Device-IP") if os.environ.get("TRUST_PROXY") == "1" else request.remote_addr
    scope = hashlib.sha256((address or "").encode()).hexdigest()
    allowed(db, "ip-" + scope, now, 60, 90)
    return scope


@app.route("/v1/device", methods=["GET", "PUT", "DELETE"])
def device():
    device_id, secret = credentials()
    now = int(time.time())
    with closing(connect()) as db, db:
        scope = network_limit(db, now)
        existing = db.execute("SELECT * FROM subscriptions WHERE id=?", (device_id,)).fetchone()
        if existing and not hmac.compare_digest(existing["token_hash"], secret):
            db.commit()
            abort(401)
        if request.method == "GET":
            if existing:
                db.execute("UPDATE subscriptions SET active_at=? WHERE id=?", (now, device_id))
            return {"active": existing is not None}
        if request.method == "DELETE":
            db.execute("DELETE FROM subscriptions WHERE id=?", (device_id,))
            return "", 204
        allowed(db, "save-" + device_id, now, 60, 20)
        if not existing:
            allowed(db, "new-" + scope, now, 3600, 20)
            allowed(db, "new-global", now, 60, 80)
        try:
            body = request.get_json()
            push = subscription(body["subscription"])
            group = body["group"]
            if body["className"] != CLASS_NAME or group not in GROUPS:
                raise ValueError("Invalid class or group")
            prefs = encode(preferences(body["preferences"]))
        except (ValueError, KeyError, TypeError):
            db.commit()
            abort(400)
        owner = db.execute("SELECT id FROM subscriptions WHERE endpoint=?", (push["endpoint"],)).fetchone()
        if owner and owner["id"] != device_id:
            db.commit()
            abort(409)
        db.execute(
            """INSERT INTO subscriptions VALUES (?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET endpoint=excluded.endpoint,push_json=excluded.push_json,
               class_group=excluded.class_group,prefs_json=excluded.prefs_json,active_at=excluded.active_at""",
            (device_id, secret, push["endpoint"], encode(push), CLASS_NAME, group, ZONE, prefs, now, now),
        )
        if existing and (existing["prefs_json"] != prefs or existing["class_group"] != group or existing["endpoint"] != push["endpoint"]):
            db.execute("UPDATE deliveries SET state='skipped' WHERE subscriber=? AND state='pending'", (device_id,))
        return {"active": True}


@app.post("/v1/test")
def test_notification():
    device_id, secret = credentials()
    now = int(time.time())
    with closing(connect()) as db, db:
        scope = network_limit(db, now)
        row = db.execute("SELECT token_hash FROM subscriptions WHERE id=?", (device_id,)).fetchone()
        if not row or not hmac.compare_digest(row[0], secret):
            db.commit()
            abort(401)
        allowed(db, "test-" + device_id, now, 60, 1)
        allowed(db, "test-hour-" + device_id, now, 3600, 5)
        allowed(db, "test-network-" + scope, now, 60, 12)
        enqueue(db, device_id, f"test:{now}", "test", {
            "title": "Уведомления подключены", "body": "Расписание 7 «И» · тестовое уведомление",
            "route": "#settings", "tag": "schedule-test",
        }, now, now + 90)
    return {"queued": True}, 202
