"""RFC 8291 encryption and VAPID through the standard Web Push library."""
import os

from pywebpush import WebPushException, webpush
import requests


class PushSession(requests.Session):
    def post(self, url, **kwargs):
        return super().post(url, allow_redirects=False, **kwargs)


def deliver(subscription, payload, ttl):
    try:
        with PushSession() as session:
            session.trust_env = False
            response = webpush(
                subscription, data=payload, ttl=ttl, timeout=7,
                vapid_private_key=os.environ["VAPID_PRIVATE_KEY"],
                vapid_claims={"sub": os.environ["VAPID_SUBJECT"]},
                requests_session=session,
            )
        return response.status_code
    except WebPushException as error:
        return error.response.status_code if error.response is not None else 400
    except requests.ConnectTimeout:
        return 503
    except requests.RequestException:
        # The provider might already have accepted the message.
        return 0
    except (ValueError, KeyError):
        return 400
