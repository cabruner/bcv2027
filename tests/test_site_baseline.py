"""Baseline regression checks for the bcv2027 static site and Supabase SQL."""

from html.parser import HTMLParser
from pathlib import Path
import re
import unittest
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parent.parent


class _AssetParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.refs: list[str] = []
        self.ids: set[str] = set()

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = dict(attrs)
        elem_id = attr_map.get("id")
        if elem_id:
            self.ids.add(elem_id)
        for key in ("src", "href"):
            val = attr_map.get(key)
            if val:
                self.refs.append(val)


def _is_local_ref(ref: str) -> bool:
    stripped = ref.strip()
    if not stripped or stripped.startswith("#"):
        return False
    lowered = stripped.lower()
    if lowered.startswith(("http://", "https://", "mailto:", "tel:", "javascript:", "data:")):
        return False
    return True


class SiteBaselineTest(unittest.TestCase):
    def test_core_files_exist(self) -> None:
        for rel in (
            "index.html",
            "app.js",
            "styles.css",
            "config.js",
            "config.example.js",
            "CNAME",
            "supabase/schema.sql",
            "supabase/rsvp.sql",
        ):
            self.assertTrue((ROOT / rel).is_file(), f"Missing required file: {rel}")

    def test_index_html_local_assets_and_core_ids(self) -> None:
        html = (ROOT / "index.html").read_text(encoding="utf-8")
        parser = _AssetParser()
        parser.feed(html)

        missing: list[str] = []
        for ref in parser.refs:
            if not _is_local_ref(ref):
                continue
            path_part = unquote(urlsplit(ref).path).lstrip("/")
            if not (ROOT / path_part).exists():
                missing.append(path_part)
        self.assertEqual(missing, [], f"Missing local assets referenced in index.html: {missing}")

        required_ids = {
            "setup-banner",
            "gate",
            "app",
            "email-form",
            "password-form",
            "reset-form",
            "rsvp-feedback",
            "whatsapp",
            "host-report",
            "rsvp-summary",
            "host-report-list",
            "download-rsvp-csv",
        }
        self.assertTrue(
            required_ids.issubset(parser.ids),
            f"Missing core DOM IDs: {sorted(required_ids - parser.ids)}",
        )

    def test_supabase_security_invariants(self) -> None:
        schema_sql = (ROOT / "supabase/schema.sql").read_text(encoding="utf-8").lower()
        rsvp_sql = (ROOT / "supabase/rsvp.sql").read_text(encoding="utf-8").lower()

        self.assertIn("alter table public.allowed_emails enable row level security;", schema_sql)
        self.assertIn("function public.is_email_allowed(", schema_sql)
        self.assertIn("function public.enforce_email_whitelist(", schema_sql)

        for label, sql in (("schema.sql", schema_sql), ("rsvp.sql", rsvp_sql)):
            self.assertIn("alter table public.rsvps enable row level security;", sql, label)
            self.assertIn("revoke all on table public.rsvps from public, anon, authenticated;", sql, label)
            self.assertIn("alter table public.guest_companions enable row level security;", sql, label)
            self.assertIn(
                "revoke all on table public.guest_companions from public, anon, authenticated;",
                sql,
                label,
            )
            for fn in ("get_my_rsvp", "set_my_rsvp", "i_am_host", "guest_rsvp_report"):
                self.assertRegex(
                    sql,
                    rf"function\s+public\.{fn}\s*\(",
                    f"{label} missing function public.{fn}",
                )

    def test_no_service_role_key_exposed_in_client_files(self) -> None:
        secret_pattern = re.compile(r"sb_secret_|service_role\"?\s*:", re.IGNORECASE)
        for rel in ("config.js", "app.js", "index.html"):
            text = (ROOT / rel).read_text(encoding="utf-8")
            self.assertIsNone(secret_pattern.search(text), f"Potential secret key found in {rel}")


if __name__ == "__main__":
    unittest.main()
