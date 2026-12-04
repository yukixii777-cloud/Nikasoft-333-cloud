"""Shared server validation. The site currently publishes only 7 «И»."""
import base64
import re
from urllib.parse import urlsplit

from cryptography.hazmat.primitives.asymmetric import ec

CLASS_NAME = "7 «И»"
GROUPS = {"all", "1 группа", "2 группа"}
TYPES = ("reminder", "change", "end", "morning", "evening", "cancel")
DEFAULTS = {
    "reminder": True, "change": True, "end": False, "morning": False,
    "evening": False, "cancel": True, "lead": 10, "morningTime": "08:00",
    "eveningTime": "19:00", "quiet": False, "quietStart": "22:00", "quietEnd": "07:00",
}
PUSH_HOSTS = {
    "web.push.apple.com", "fcm.googleapis.com", "android.googleapis.com",
    "updates.push.services.mozilla.com", "push.services.mozilla.com",
}


def decoded(value, length):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]+={0,2}", value) or len(value) > 90:
        raise ValueError("Invalid key")
    data = base64.urlsafe_b64decode(value.rstrip("=") + "=" * (-len(value.rstrip("=")) % 4))
    if len(data) != length:
        raise ValueError("Invalid key size")
    return data


def subscription(data):
    endpoint = data["endpoint"]
    if not isinstance(endpoint, str) or len(endpoint) > 2048 or any(ord(char) < 33 or ord(char) > 126 for char in endpoint):
        raise ValueError("Invalid endpoint")
    url = urlsplit(endpoint)
    host = url.hostname or ""
    windows = re.fullmatch(r"[a-z0-9-]+\.notify\.windows\.com", host)
    apple = re.fullmatch(r"[a-z0-9-]+\.push\.apple\.com", host)
    if (url.scheme != "https" or url.netloc != host or url.fragment or not url.path.startswith("/")
            or not (host in PUSH_HOSTS or windows or apple)):
        raise ValueError("Unsupported push service")
    keys = data["keys"]
    ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), decoded(keys["p256dh"], 65))
    decoded(keys["auth"], 16)
    return {"endpoint": endpoint, "keys": {"p256dh": keys["p256dh"], "auth": keys["auth"]}}


def preferences(data):
    if not isinstance(data, dict) or set(data) != set(DEFAULTS):
        raise ValueError("Invalid preferences")
    if any(type(data[key]) is not bool for key in (*TYPES, "quiet")):
        raise ValueError("Invalid switch")
    if type(data["lead"]) is not int or data["lead"] not in (1, 5, 10, 15, 30):
        raise ValueError("Invalid lead time")
    for key in ("morningTime", "eveningTime", "quietStart", "quietEnd"):
        if not isinstance(data[key], str) or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", data[key]):
            raise ValueError("Invalid time")
    return data


def quiet_at(prefs, clock):
    if not prefs["quiet"]:
        return False
    start, end = prefs["quietStart"], prefs["quietEnd"]
    if start < end:
        return start <= clock < end
    return clock >= start or clock < end
