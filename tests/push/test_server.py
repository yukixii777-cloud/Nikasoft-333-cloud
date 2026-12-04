import os
from contextlib import closing
from datetime import datetime
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from push_server.keys import encoded
from push_server.planner import SCHOOL_ZONE
from push_server.settings import CLASS_NAME, DEFAULTS, quiet_at
from push_server.store import connect, encode, initialize
from push_server.worker import claim, plan, send_one, update_source
from push_server.transport import deliver

ORIGIN = "https://schedule.example"
AUTH = "Bearer " + "1" * 32 + "." + "a" * 64


def public_key(private):
    return encoded(private.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint))


def body():
    receiver = ec.generate_private_key(ec.SECP256R1())
    return {
        "className": CLASS_NAME, "group": "2 группа", "preferences": DEFAULTS.copy(),
        "subscription": {"endpoint": "https://fcm.googleapis.com/fcm/send/testing",
                         "keys": {"auth": encoded(b"x" * 16), "p256dh": public_key(receiver)}},
    }


class ServerTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        environment = patch.dict(os.environ, {"PUSH_DB": str(Path(directory.name) / "test.sqlite3"), "SITE_ORIGIN": ORIGIN})
        environment.start()
        self.addCleanup(environment.stop)
        initialize()
        from push_server.api import app
        app.config["TESTING"] = True
        self.client = app.test_client()
        self.headers = {"Origin": ORIGIN, "Authorization": AUTH}

    def register(self):
        return self.client.put("/v1/device", headers=self.headers, json=body())

    def test_registration_authorization_group_and_rate_limit(self):
        self.assertEqual(self.register().status_code, 200)
        result = self.client.get("/v1/device", headers=self.headers)
        self.assertEqual(result.json, {"active": True})
        self.assertEqual(result.headers["Access-Control-Allow-Origin"], ORIGIN)
        self.assertEqual(self.client.get("/v1/device", headers={"Origin": ORIGIN, "Authorization": AUTH[:-1]+"b"}).status_code, 401)
        self.assertEqual(self.client.get("/v1/device", headers={"Origin": "https://other.example", "Authorization": AUTH}).status_code, 403)
        other = {"Origin": ORIGIN, "Authorization": "Bearer " + "2" * 32 + "." + "b" * 64}
        self.assertEqual(self.client.put("/v1/device", headers=other, json=body()).status_code, 409)
        updated = body()
        updated["group"] = "1 группа"
        updated["preferences"]["lead"] = 15
        self.assertEqual(self.client.put("/v1/device", headers=self.headers, json=updated).status_code, 200)
        with closing(connect()) as db:
            row = db.execute("SELECT class_group,prefs_json FROM subscriptions").fetchone()
            self.assertEqual(row["class_group"], "1 группа")
            self.assertEqual(json.loads(row["prefs_json"])["lead"], 15)
        self.assertEqual(self.client.post("/v1/test", headers=self.headers).status_code, 202)
        self.assertEqual(self.client.post("/v1/test", headers=self.headers).status_code, 429)
        self.assertEqual(self.client.delete("/v1/device", headers=self.headers).status_code, 204)
        self.assertEqual(self.client.get("/v1/device", headers=self.headers).json, {"active": False})
        self.assertEqual(self.client.post("/v1/test", headers=self.headers).status_code, 401)

    def test_arbitrary_provider_and_class_are_rejected(self):
        data = body()
        data["subscription"]["endpoint"] = "https://localhost/send"
        self.assertEqual(self.client.put("/v1/device", headers=self.headers, json=data).status_code, 400)
        data = body()
        data["className"] = "10 А"
        self.assertEqual(self.client.put("/v1/device", headers=self.headers, json=data).status_code, 400)

    def test_outbox_deduplication_retry_and_expired_subscription(self):
        self.register()
        now = int(datetime(2026, 12, 4, 13, 0, tzinfo=SCHOOL_ZONE).timestamp())
        days = {"2026-12-04": {"holiday": False, "lessons": [
            {"start": 47400, "end": 49800, "slot": 7, "entries": [
                {"subject": "Свой предмет", "room": "2", "group": "2 группа", "teacher": "", "cancelled": False},
                {"subject": "Другая группа", "room": "", "group": "1 группа", "teacher": "", "cancelled": False}
            ]}
        ]}}
        with closing(connect()) as db, db:
            db.execute("INSERT INTO schedule_state VALUES (1,?,?,?,1)", (encode(days), "sample", now))
        plan(now)
        plan(now + 3)
        [job] = claim(now + 3)
        self.assertEqual(claim(now + 4), [])
        self.assertNotIn("Другая группа", job["payload"])
        send_one(job, send=lambda *args: 503, wall_clock=lambda: now + 3)
        [retry] = claim(now + 25)
        self.assertEqual(retry["attempts"], 1)
        send_one(retry, send=lambda *args: 410, wall_clock=lambda: now + 25)
        self.assertEqual(self.client.get("/v1/device", headers=self.headers).json, {"active": False})

    def test_stale_source_and_quiet_window(self):
        self.register()
        now = int(datetime(2026, 12, 4, 13, 0, tzinfo=SCHOOL_ZONE).timestamp())
        with closing(connect()) as db, db:
            db.execute("INSERT INTO schedule_state VALUES (1,'{}','sample',?,1)", (now - 901,))
        with patch("push_server.worker.find_export", side_effect=OSError):
            with self.assertRaises(OSError):
                update_source(now)
        plan(now)
        self.assertEqual(claim(now), [])
        with closing(connect()) as db:
            self.assertEqual(db.execute("SELECT checked_at FROM schedule_state").fetchone()[0], now - 901)
        prefs = {**DEFAULTS, "quiet": True}
        self.assertTrue(quiet_at(prefs, "23:00"))
        self.assertTrue(quiet_at(prefs, "06:59"))
        self.assertFalse(quiet_at(prefs, "07:00"))

    def test_real_vapid_and_encryption_without_external_delivery(self):
        sender = ec.generate_private_key(ec.SECP256R1())
        private = encoded(sender.private_numbers().private_value.to_bytes(32, "big"))
        settings = {"VAPID_PRIVATE_KEY": private, "VAPID_SUBJECT": "mailto:admin@example.org"}
        with patch.dict(os.environ, settings), patch("requests.Session.post") as post:
            post.return_value.status_code = 201
            self.assertEqual(deliver(body()["subscription"], '{"title":"hello"}', 60), 201)
            args = post.call_args.kwargs
            self.assertFalse(args["allow_redirects"])
            self.assertEqual(args["headers"]["content-encoding"], "aes128gcm")
            self.assertTrue(args["headers"]["authorization"].startswith("vapid "))
            self.assertNotIn(b"hello", args["data"])
