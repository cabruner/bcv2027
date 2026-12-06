"""Static checks for host guest/companion management."""

from pathlib import Path
import re

import pytest

ROOT = Path(__file__).resolve().parents[1]
SQL_FILES = (ROOT / "supabase/schema.sql", ROOT / "supabase/rsvp.sql")
HOST_RPCS = (
    "host_add_guest",
    "host_update_guest",
    "host_remove_guest",
    "host_set_rsvp",
    "host_upsert_companion",
    "host_remove_companion",
    "host_promote_companion",
)


def read(path):
    return path.read_text(encoding="utf-8")


def flat(value):
    return re.sub(r"\s+", " ", value).lower()


def function_parts(sql, name):
    match = re.search(
        rf"create\s+or\s+replace\s+function\s+public\.{name}\s*\(.*?\$\$(.*?)\$\$",
        sql,
        re.IGNORECASE | re.DOTALL,
    )
    assert match, f"missing public.{name}()"
    header = match.group(0)[: match.start(1) - match.start(0)]
    return flat(header), flat(match.group(1))


def missing(items, haystack):
    return [item for item in items if item not in haystack]


@pytest.mark.parametrize("path", SQL_FILES, ids=lambda path: path.name)
def test_host_rpcs_are_security_definer_and_host_guarded(path):
    sql = read(path)
    for name in HOST_RPCS:
        header, body = function_parts(sql, name)
        assert "security definer" in header, f"{path.name}:{name} not security definer"
        assert re.search(r"set\s+search_path\s*=\s*public", header), (
            f"{path.name}:{name} missing pinned search_path"
        )
        assert "public.i_am_host()" in body, f"{path.name}:{name} missing host check"
        assert "'not authorized'" in body, f"{path.name}:{name} missing guard error"


@pytest.mark.parametrize("path", SQL_FILES, ids=lambda path: path.name)
def test_host_validation_and_self_host_protections(path):
    sql = flat(read(path))
    for phrase in (
        "invalid email",
        "invalid rsvp",
        "name is required",
        "email already on the guest list",
        "guest not found",
        "companion not found",
        "cannot change your own email",
        "cannot remove a host",
    ):
        assert phrase in sql, f"{path.name} missing validation/protection: {phrase}"
    assert "normalized_email !~ '^[^@]+@[^@]+\\.[^@]+$'" in sql, (
        f"{path.name} missing email-format validation"
    )

    _, update_body = function_parts(read(path), "host_update_guest")
    assert "caller_email" in update_body
    assert "auth.jwt()" in update_body

    _, remove_body = function_parts(read(path), "host_remove_guest")
    assert "target.is_host" in remove_body


@pytest.mark.parametrize("path", SQL_FILES, ids=lambda path: path.name)
def test_child_rows_migrate_and_report_shape(path):
    raw = read(path)

    _, update_body = function_parts(raw, "host_update_guest")
    assert "insert into public.allowed_emails" in update_body
    assert re.search(r"update\s+public\.rsvps\s+set\s+email\s*=\s*normalized_email", update_body)
    assert re.search(
        r"update\s+public\.guest_companions\s+set\s+guest_email\s*=\s*normalized_email",
        update_body,
    )
    assert "delete from public.allowed_emails" in update_body

    _, promote_body = function_parts(raw, "host_promote_companion")
    assert "insert into public.rsvps" in promote_body
    assert "delete from public.guest_companions" in promote_body
    assert "companion.status" in promote_body

    lowered = raw.lower()
    drop_at = lowered.find("drop function if exists public.guest_rsvp_report();")
    create_at = lowered.find("create or replace function public.guest_rsvp_report()")
    assert drop_at != -1 and create_at != -1 and drop_at < create_at, (
        f"{path.name} must drop guest_rsvp_report before recreating it"
    )
    header, report_body = function_parts(raw, "guest_rsvp_report")
    assert "companion_of text" in header, f"{path.name} report missing companion_of"
    assert "is_host boolean" in header, f"{path.name} report missing is_host"
    for token in ("union all", "c.guest_email", "a.is_host", "auth.users"):
        assert token in report_body, f"{path.name} report missing {token}"


def test_sql_shared_block_is_synchronized_and_rerunnable():
    schema, rsvp = (read(path) for path in SQL_FILES)
    for path, sql in zip(SQL_FILES, (schema, rsvp)):
        lowered = flat(sql)
        for marker in (
            "add column if not exists",
            "create table if not exists",
            "create or replace function",
            "drop function if exists",
        ):
            assert marker in lowered, f"{path.name} missing rerunnable marker: {marker}"
    assert "safe to re-run" in flat(rsvp), "rsvp.sql must document rerun safety"

    start = "alter table public.allowed_emails\n  add column if not exists is_host"
    assert schema.find(start) >= 0 and rsvp.find(start) >= 0
    assert schema[schema.find(start):].strip() == rsvp[rsvp.find(start):].strip(), (
        "schema.sql and rsvp.sql shared host/RSVP blocks differ"
    )


def test_required_host_html_controls_exist():
    html = read(ROOT / "index.html")
    ids = set(re.findall(r'\bid="([^"]+)"', html))
    required = {
        "host-report",
        "nav-host-report",
        "rsvp-summary",
        "host-report-list",
        "download-rsvp-csv",
        "host-feedback",
        "host-search",
        "host-filter",
        "host-type-filter",
        "host-add-guest-form",
        "host-add-name",
        "host-add-email",
    }
    assert not (required - ids), f"missing host controls: {sorted(required - ids)}"
    for element_id in ("host-report", "nav-host-report"):
        assert re.search(rf'\bid="{element_id}"[^>]*\bhidden\b', html), (
            f"{element_id} must start hidden"
        )
    for value in ("all", "yes", "maybe", "no", "none", "guests", "companions"):
        assert f'value="{value}"' in html, f"missing host filter option: {value}"


def test_app_uses_host_rpcs_and_expected_parameters():
    js = read(ROOT / "app.js")
    assert ".rpc(" in js
    for name in HOST_RPCS + ("i_am_host", "guest_rsvp_report"):
        assert re.search(rf'["\']{name}["\']', js), f"app.js missing RPC: {name}"
    for param in (
        "original_email",
        "new_email",
        "new_name",
        "target_email",
        "new_status",
        "is_companion",
        "parent_email",
        "companion_name",
    ):
        assert re.search(rf"\b{param}\b", js), f"app.js missing RPC param: {param}"


def test_app_preview_and_confirmation_logic():
    js = read(ROOT / "app.js")
    assert "isLocalPreview" in js
    assert re.search(r"function\s+inPreviewMode\s*\(", js), "missing preview-mode helper"
    assert "previewReportRows" in js, "host report preview must not require Supabase"
    assert re.search(r"\binPreviewMode\(\)", js), "host paths must branch for preview"
    assert re.search(r"\bconfirm\w*\s*\(", js), "destructive host actions need confirmation"


def test_app_csv_and_summary_handle_full_report():
    js = read(ROOT / "app.js")
    for token in (
        "function renderHostSummary",
        "function csvCell",
        "function downloadHostCsv",
        "rsvpSummary",
        "hostReportRows",
        "companion_of",
        "is_host",
    ):
        assert token in js, f"app.js missing report logic: {token}"
    assert "text/csv" in js and re.search(r"\.csv\b", js)
    for label in ("Yes", "Maybe", "No", "No reply"):
        assert label in js, f"summary missing label: {label}"


def test_readme_documents_one_time_rsvp_sql_for_existing_projects():
    readme = read(ROOT / "README.md")
    lowered = flat(readme)
    assert "one-time" in lowered, "README missing one-time setup guidance"
    assert "existing project" in lowered, "README missing existing-project guidance"
    assert "supabase/rsvp.sql" in readme
    assert re.search(r"\brun\b.{0,120}\brsvp\.sql", lowered), (
        "README must tell existing projects to run supabase/rsvp.sql"
    )