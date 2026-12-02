"""End-to-end checks for scripts/verify_wikipedia.py."""

import importlib.util
import io
import json
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import unquote

from trendlab.wikipedia import (Cache, Client, collect_edition, day_range,
                                export_edition)

END = date(2026, 11, 12)
START = END - timedelta(days=59)

spec = importlib.util.spec_from_file_location(
    "verify_wikipedia", Path(__file__).resolve().parent.parent / "scripts/verify_wikipedia.py")
verifier = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verifier)


def history(title, count=100):
    return {"items": [{"project": "en.wikipedia", "article": title,
                       "access": "all-access", "agent": "user", "granularity": "daily",
                       "timestamp": day.strftime("%Y%m%d00"), "views": count}
                      for day in day_range(START, END)]}


class FakeMediaWiki:
    """Serve a chart, its metadata and histories without touching the network."""

    def __init__(self, chart_title, page_title, normalized):
        self.chart_title = chart_title
        self.page_title = page_title
        self.normalized = normalized

    def __call__(self, request, timeout):
        url = request.full_url
        if "/top/" in url:
            payload = {"items": [{"project": "en.wikipedia", "access": "all-access",
                "year": str(END.year), "month": str(END.month), "day": str(END.day),
                "articles": [{"article": self.chart_title, "views": 77777, "rank": 1},
                             {"article": "Main_Page", "views": 999999, "rank": 2}]}]}
        elif "/w/api.php?" in url:
            query = {"general": {"mainpage": "Main Page"},
                     "pages": [{"title": self.page_title, "ns": 0},
                               {"title": "Main Page", "ns": 0}]}
            if self.normalized:
                query["normalized"] = self.normalized
            payload = {"query": query}
        else:
            title = unquote(url.split("/user/")[1].split("/daily/")[0])
            payload = history(title)
        return io.BytesIO(json.dumps(payload).encode())


class VerificationTests(unittest.TestCase):
    def export_and_verify(self, source):
        with tempfile.TemporaryDirectory() as name:
            directory = Path(name)
            cache = Cache(directory / "cache.sqlite")
            try:
                client = Client(cache, opener=source, spacing=0)
                dataset = collect_edition(client, "en", 1, END)
            finally:
                cache.close()
            output = directory / "site"
            export_edition(output, dataset)
            return verifier.verify(output, directory / "cache.sqlite")

    def test_normalized_mediawiki_title_is_resolved(self):
        report = self.export_and_verify(
            FakeMediaWiki("Café", "Cafe", [{"from": "Café", "to": "Cafe"}]))
        self.assertEqual(report[0]["language"], "en")
        self.assertEqual(report[0]["articles"], 1)

    def test_unnormalized_title_still_verifies(self):
        report = self.export_and_verify(FakeMediaWiki("Alpha", "Alpha", None))
        self.assertEqual(report[0]["language"], "en")
        self.assertEqual(report[0]["articles"], 1)


if __name__ == "__main__":
    unittest.main()
