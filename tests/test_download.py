from io import BytesIO
import unittest
from unittest.mock import patch
from urllib.error import URLError
from urllib.request import Request

from scripts.update_schedule import SameOriginRedirect, download


class DownloadTests(unittest.TestCase):
    def redirect(self, target):
        return SameOriginRedirect().redirect_request(
            Request("https://school.example/export"), None, 302, "Found", {}, target
        )

    def test_redirect_must_stay_on_original_https_origin(self):
        target = "https://school.example/latest"
        self.assertEqual(self.redirect(target).full_url, target)
        for url in ("http://school.example/latest", "https://other.example/latest",
                    "https://school.example:8443/latest"):
            with self.subTest(url=url), self.assertRaises(URLError):
                self.redirect(url)

    @patch("scripts.update_schedule.build_opener")
    def test_limited_response_body(self, opener):
        for size in (4, 5):
            opener.return_value.open.return_value = BytesIO(b"a" * size)
            if size == 4:
                self.assertEqual(download("https://school.example/export", 4), "aaaa")
            else:
                with self.assertRaises(ValueError):
                    download("https://school.example/export", 4)
