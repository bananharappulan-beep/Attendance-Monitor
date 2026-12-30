"""ESSL -> Neon.

For every ESSL location this downloads the Daily Attendance Report for the last FETCH_DAYS days
(default 40, ending today), then REPLACES that location's Neon table with the fresh rows in one
transaction. Finally every table is cleaned of rows older than the window. Run it daily:

    python data_fetch.py
"""
import json
import logging
import os
import re
from datetime import timedelta
from pathlib import Path
from time import monotonic

import pandas as pd
from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import sync_playwright
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError

import db
from config import Config

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("attendance.data_fetch")

BASE_DIR = Path(__file__).resolve().parent

URL      = os.environ.get("ESSL_URL", "http://www.esslcloud.com/OASIS/")
ALIMS_URL = "http://www.esslcloud.com/Alims/"
USER     = os.environ.get("ESSL_USER", "essl")
PASS     = os.environ.get("ESSL_PASS", "essl")
HEADLESS = os.environ.get("HEADLESS", "1") == "1"

LOCATION_MAP = db.LOCATION_MAP          # ESSL location name -> branch tab (-> Neon table)
# ALIMS account location names. All other locations continue to use ESSL_URL.
ALIMS_LOCATION_MAP = {
    "Bangalore": "ALIMS BANGALORE",
    "Calicut": "ALIMS KOZHIKODE",
    "Kochi": "ALIMS ERNAKULAM",
    "Manjeri": "ALIMS MANJERI",
}
ALIMS_LOCATIONS = frozenset(ALIMS_LOCATION_MAP)
LOCATION_SET_VERSION = "alims-separate-tables-v1"
ALL_LOCATIONS = list(dict.fromkeys([*LOCATION_MAP, *ALIMS_LOCATIONS]))
PROGRESS_FILE = BASE_DIR / ".data_fetch_progress.json"


class NoRecordsFound(RuntimeError):
    """ESSL generated no report rows for the requested location/date window."""


# ---------------------------------------------------------------- progress (resume after failure)
def _save_progress(window, remaining, fetch_complete=False):
    state = {
        "window": window,
        "remaining": remaining,
        "fetch_complete": fetch_complete,
        "source_version": LOCATION_SET_VERSION,
    }
    temporary = PROGRESS_FILE.with_suffix(".tmp")
    temporary.write_text(json.dumps(state), encoding="utf-8")
    os.replace(temporary, PROGRESS_FILE)


def _load_progress(window):
    """-> (locations still to fetch, resuming?)  A new day = a new window = start over."""
    if not PROGRESS_FILE.exists():
        return list(ALL_LOCATIONS), False
    try:
        state = json.loads(PROGRESS_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise RuntimeError(f"Could not read fetch progress file: {error}") from error

    if state.get("window") != window:
        return list(ALL_LOCATIONS), False
    if state.get("source_version") != LOCATION_SET_VERSION:
        return list(ALL_LOCATIONS), False
    if state.get("fetch_complete") is True:
        return [], True

    remaining = state.get("remaining")
    if not isinstance(remaining, list) or any(
        location not in ALL_LOCATIONS for location in remaining
    ):
        raise RuntimeError("Fetch progress file contains an invalid remaining-location list.")
    if not remaining:
        raise RuntimeError("Fetch progress file has no locations but is not marked complete.")
    return list(dict.fromkeys(remaining)), True


def _windows(start, end, chunk_days):
    """Split start..end into pieces of at most chunk_days (0 = one piece)."""
    if chunk_days <= 0:
        return [(start, end)]
    pieces, current = [], start
    while current <= end:
        stop = min(end, current + timedelta(days=chunk_days - 1))
        pieces.append((current, stop))
        current = stop + timedelta(days=1)
    return pieces


# ---------------------------------------------------------------- ESSL browser steps
def open_report_form(page):
    for frame in page.frames:
        try:
            generate = frame.get_by_text("Generate Report")
            location = frame.locator(
                "select[id$='_drp_EmployeeLocation'], select[name$='$drp_EmployeeLocation']"
            )
            if generate.count() and generate.is_visible() and location.count():
                return frame
        except PlaywrightError as error:
            message = str(error)
            if (
                "Execution context was destroyed" not in message
                and "Frame was detached" not in message
            ):
                raise

    page.get_by_text("Reports", exact=True).first.hover()
    page.wait_for_timeout(1500)
    item = page.locator("td.easyMenuItemContentCell",
                        has_text=re.compile(r"^\s*Daily Attendance Report\s*$")).first
    item.evaluate("el => el.click()")
    deadline = monotonic() + 30
    while monotonic() < deadline:
        for frame in page.frames:
            try:
                if frame.locator("text=Generate Report").count() > 0:
                    return frame
            except PlaywrightError as error:
                message = str(error)
                if (
                    "Execution context was destroyed" not in message
                    and "Frame was detached" not in message
                ):
                    raise
        page.wait_for_timeout(500)
    raise RuntimeError("Daily Attendance Report form did not appear within 30 seconds")


def tick(frame, text):
    """Tick a checkbox by its label text (does nothing if already ticked)."""
    checkbox = frame.get_by_label(text).first
    if checkbox.count():
        if not checkbox.is_checked():
            checkbox.check(timeout=3000)
    else:
        frame.get_by_text(text).first.click()
    frame.wait_for_timeout(1000)


def select_location(frame, loc):
    employee_location = frame.locator(
        "select[id$='_drp_EmployeeLocation'], select[name$='$drp_EmployeeLocation']"
    )
    if employee_location.count():
        select = employee_location.first
        deadline = monotonic() + 30
        while not select.is_enabled() and monotonic() < deadline:
            frame.wait_for_timeout(250)
        if not select.is_enabled():
            raise RuntimeError(
                f"ESSL location dropdown stayed disabled after enabling Filter Employee "
                f"for '{loc}'."
            )
        options = [option.strip() for option in select.locator("option").all_inner_texts()]
        for option in options:
            if option.casefold() == loc.casefold():
                select.select_option(label=option)
                return option
        raise RuntimeError(f"Location '{loc}' not found in the ESSL employee-location dropdown.")

    selects = frame.locator("select")
    for i in range(selects.count()):
        select = selects.nth(i)
        if not select.is_enabled():
            continue
        options = [o.strip() for o in select.locator("option").all_inner_texts()]
        for opt in options:
            if opt.lower() == loc.lower():
                select.select_option(label=opt)
                return opt
    raise RuntimeError(f"Location '{loc}' not found in ESSL dropdown")


def _login_error_details(page):
    try:
        title = page.title()
    except Exception:
        title = "unavailable"

    try:
        body_text = page.locator("body").inner_text(timeout=5000)
    except Exception:
        body_text = ""

    error_lines = []
    for line in body_text.splitlines():
        line = line.strip()
        if not line or not re.search(
            r"\b(error|invalid|incorrect|failed|failure|session|password|username|login)\b",
            line,
            flags=re.IGNORECASE,
        ):
            continue
        for secret in (USER, PASS):
            if len(secret) >= 3:
                line = re.sub(re.escape(secret), "[redacted]", line, flags=re.IGNORECASE)
        error_lines.append(line[:300])
        if len(error_lines) == 5:
            break

    details = [f"URL: {page.url}", f"Title: {title}"]
    if error_lines:
        details.append("Visible error text: " + " | ".join(error_lines))
    else:
        details.append("No visible error text was found.")
    return "; ".join(details)


def _login(page, url):
    """Open and log in to one ESSL account."""
    for attempt in range(1, 4):
        try:
            page.goto(url, timeout=120000, wait_until="domcontentloaded")
            break
        except PlaywrightTimeoutError:
            if attempt == 3:
                raise
            print(f"ESSL page is slow (attempt {attempt}/3), retrying...", flush=True)
            page.wait_for_timeout(5000)
    page.wait_for_selector("input[name='StaffloginDialog$txt_LoginName']", timeout=90000)
    page.fill("input[name='StaffloginDialog$txt_LoginName']", USER)
    page.fill("input[name='StaffloginDialog$Txt_Password']", PASS)
    page.click("[name='StaffloginDialog$Btn_Ok']")
    try:
        page.wait_for_load_state("networkidle", timeout=45000)
    except PlaywrightTimeoutError:
        pass                      # ESSL never fully idles; the login check below decides
    page.wait_for_timeout(2000)
    login_form = page.locator(
        "input[name='StaffloginDialog$txt_LoginName']"
    )
    if "CustomError" in page.url or login_form.is_visible():
        raise RuntimeError(
            "ESSL login failed or the session was rejected. "
            + _login_error_details(page)
        )
    print("Login done. Page:", page.url)


def download_for_location(page, loc, path, start, end):
    """Download the Daily Attendance Report (CSV) for `loc` from `start` to `end` (inclusive)."""
    frame = open_report_form(page)

    # 1. Tick Filter Employee and pick the location first
    tick(frame, "Filter Employee")
    chosen = select_location(frame, loc)
    print("Location selected:", chosen)

    # 2. Tick Recalculate Attendance
    tick(frame, "Recalculate Attendance")

    # 3. From / To dates and CSV Export last (so nothing resets them)
    sel = frame.locator("select")
    labels = [
        (1, str(start.day)), (2, start.strftime("%b")), (3, str(start.year)),
        (4, str(end.day)),   (5, end.strftime("%b")),   (6, str(end.year)),
    ]
    for i, lab in labels:
        try:
            sel.nth(i).select_option(label=lab)
        except Exception as e:
            print(f"Dropdown {i} skipped ({lab}):", str(e)[:80])
    frame.locator("select:has(option:text-is('CSV Export'))").first.select_option(label="CSV Export")

    # 4. Generate and catch the download
    download = _wait_for_report_download(page, frame, loc, start, end)
    download.save_as(path)
    print(f"Downloaded {start} to {end}:", path)


def _read_csv(path):
    return pd.read_csv(path, dtype=str, keep_default_na=False,
                       encoding="utf-8-sig", encoding_errors="replace")


def _wait_for_report_download(page, frame, loc, start, end):
    downloads = []

    def capture_download(download):
        downloads.append(download)

    page.on("download", capture_download)
    try:
        frame.get_by_text("Generate Report").first.click()
        deadline = monotonic() + 180
        while monotonic() < deadline:
            if downloads:
                return downloads[0]
            body = frame.locator("body").inner_text(timeout=5000)
            if downloads:
                return downloads[0]
            if re.search(r"\bno\s+record\s+found\b", body, flags=re.IGNORECASE):
                raise NoRecordsFound(
                    f"ESSL returned no records for {loc} from {start} through {end}."
                )
            error = re.search(r"Error:.*", body)
            if error:
                raise RuntimeError(f"No download. Form message: {error.group(0)}")
            page.wait_for_timeout(250)
        raise RuntimeError("No download after waiting 180 seconds for the ESSL report.")
    finally:
        page.remove_listener("download", capture_download)


# ---------------------------------------------------------------- Neon
def push_to_neon(tab_name, df):
    """Replace the branch table with the fetched rows. Returns the number of rows stored."""
    rows, stats = db.prepare_rows(df)
    table = db.table_name(tab_name)
    if stats["bad_date"] or stats["no_code"] or stats["duplicates"]:
        print(
            f"{tab_name}: skipped {stats['bad_date']} row(s) without a valid date, "
            f"{stats['no_code']} without an employee code; {stats['duplicates']} duplicate(s) merged."
        )
    if not rows:
        # Never wipe a table because of an empty / unreadable report.
        print(f"{tab_name}: ESSL returned no usable rows - existing data in '{table}' kept.")
        return 0
    with db.session() as conn:
        removed = db.replace_rows(conn, table, rows)
    print(f"Neon updated: {table} ({removed} old rows replaced by {len(rows)} new rows)")
    return len(rows)


def _source_url(location):
    return ALIMS_URL if location in ALIMS_LOCATIONS else URL


def _tab_name(location, source_url):
    if source_url == ALIMS_URL:
        return ALIMS_LOCATION_MAP[location]
    return LOCATION_MAP[location]


def cleanup(start):
    """Daily cleanup: remove everything older than the window from every branch table."""
    with db.session() as conn:
        removed = db.cleanup_old(conn, start)
    print(f"Cleanup: {removed} row(s) older than {start} deleted.")
    return removed


# ---------------------------------------------------------------- main job
def run(retain_progress=False):
    start, end = db.fetch_window()
    window = f"{start.isoformat()}..{end.isoformat()}"
    pieces = _windows(start, end, Config.FETCH_CHUNK_DAYS)

    pending_locations, resuming = _load_progress(window)
    if resuming and not pending_locations:
        print(f"Fetch for {window} is complete; nothing more to do.")
        return
    if resuming:
        print(
            f"Resuming fetch for {window}; {len(pending_locations)} location(s) remain: "
            + ", ".join(pending_locations)
        )
    else:
        print(f"Starting fetch for {window} ({(end - start).days + 1} days); "
              f"{len(pending_locations)} locations.")

    # Fail fast (before opening ESSL) if Neon is unreachable or a table is missing.
    with db.session() as conn:
        for tab in db.ALIMS_TABS:
            db.ensure_attendance_table(conn, db.table_name(tab))
        missing = db.missing_tables(conn)
    if missing:
        raise RuntimeError(
            "These Neon tables do not exist: " + ", ".join(missing)
            + ". Run attendance_tables.sql in the Neon SQL Editor first."
        )
    _save_progress(window, pending_locations)

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=HEADLESS, args=["--no-sandbox"])

        try:
            failed_locations = []
            source_groups = (
                ("ALIMS", ALIMS_URL, [
                    location for location in pending_locations
                    if _source_url(location) == ALIMS_URL
                ]),
                ("ESSL", URL, [
                    location for location in pending_locations
                    if _source_url(location) == URL
                ]),
            )
            for source_name, source_url, locations in source_groups:
                if not locations:
                    continue
                page = browser.new_page(
                    accept_downloads=True, viewport={"width": 1600, "height": 900}
                )
                try:
                    _login(page, source_url)
                except Exception:
                    failed_locations.extend(locations)
                    log.exception("%s ESSL login failed", source_name)
                    print(f"FAILED {source_name} login; locations will be retried.", flush=True)
                    continue

                for essl_loc in locations:
                    tab = _tab_name(essl_loc, source_url)
                    safe = re.sub(r"[^A-Za-z0-9]+", "_", essl_loc)
                    print(f"Fetching {essl_loc} -> {db.table_name(tab)}...", flush=True)
                    frames = []
                    try:
                        for piece_start, piece_end in pieces:
                            path = BASE_DIR / f"report_{safe}.csv"
                            try:
                                try:
                                    download_for_location(
                                        page,
                                        essl_loc,
                                        str(path),
                                        piece_start,
                                        piece_end,
                                    )
                                except NoRecordsFound as error:
                                    print(str(error), flush=True)
                                    continue
                                frames.append(_read_csv(path))
                            finally:
                                path.unlink(missing_ok=True)
                                print("CSV removed:", path.name)
                        if frames:
                            df = pd.concat(frames, ignore_index=True)
                            print(f"{essl_loc} -> {tab}: {len(df)} rows for {window}")
                            push_to_neon(tab, df)
                        else:
                            print(
                                f"{essl_loc}: ESSL returned no records for {window}; "
                                f"existing data in '{db.table_name(tab)}' kept."
                            )
                        pending_locations.remove(essl_loc)
                        _save_progress(window, pending_locations)
                        print(f"Completed {essl_loc}.", flush=True)
                    except Exception:
                        failed_locations.append(essl_loc)
                        log.exception("Failed to fetch or store ESSL report for %s", essl_loc)
                        print(f"FAILED {essl_loc}; it will be retried.", flush=True)
            if failed_locations:
                _save_progress(window, failed_locations)
                cleanup(start)
                raise RuntimeError(
                    "ESSL data fetch failed for locations: "
                    + ", ".join(failed_locations)
                )
        finally:
            browser.close()

    cleanup(start)
    _save_progress(window, [], fetch_complete=True)
    print(f"Fetch for {window} completed successfully.", flush=True)
    if not retain_progress:
        PROGRESS_FILE.unlink(missing_ok=True)


if __name__ == "__main__":
    run()