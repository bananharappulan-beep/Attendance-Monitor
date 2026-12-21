# Attendance Monitor (Flask + Neon PostgreSQL)

ESSL -> **Neon** (one table per branch) -> dashboard. Google Sheets is no longer used.

## How the data flows
1. `data_fetch.py` logs in to ESSL and, for each source location, downloads the *Daily Attendance
   Report* (CSV) for the **last 40 days ending today**. ALIMS locations (`Bangalore`, `Calicut`, `Kochi`,
   and `Manjeri`) use the hard-coded ALIMS URL; every other location uses `ESSL_URL`.
2. Each branch table is **replaced** with the fresh rows in one transaction (old rows deleted + new rows
   inserted together, so the dashboard never sees a half-empty table). An empty or unreadable report never
   wipes a table. ESSL's explicit "No Record Found" response is treated as an empty date window and does not
   replace that location's existing rows (normal retention cleanup still applies).
3. **Daily cleanup:** after the fetch, every table is trimmed of rows older than the 40-day window.
4. `neon_sync.py` reads the tables for the dashboard. The P/H/A matrix is calculated from the stored punch
   rows (P = more than 5h, H = 4h through 5h, A = less than 4h / no record / punch-in after 14:00), so
   there is no separate output sheet any more.

The job runs automatically every day at `FETCH_HOUR:FETCH_MINUTE` (default 04:00, `TIMEZONE`) while the app
is running, and manually from the developer **Sync** sidebar (Fetch Data = fetch + replace + cleanup;
Archive = cleanup only). It can also be run on its own, e.g. from cron: `python data_fetch.py`.

## Setup
1. In the Neon SQL Editor run `attendance_tables.sql` (click **Run**, not Explain). It creates the normal
   branch tables; the four ALIMS source tables are created automatically when the fetch starts.
2. `pip install -r requirements.txt` and `playwright install chromium` (the Docker image already has it).
3. Copy `.env.example` to `.env` and set `DATABASE_URL`, `ESSL_USER`, `ESSL_PASS`. The ALIMS account
   URL is hard-coded as `http://www.esslcloud.com/Alims/`.
4. `python app.py` -> http://localhost:8080. Production: `gunicorn -w 1 -b 0.0.0.0:8080 app:app`
   (keep a single worker so the daily scheduler and in-memory cache run once).

## Fetch window
**Developer setting:** the number of days can be changed in the web app without touching `.env` - sidebar
**SYNC -> Fetch Days** (developer login only; allowed 7 to 180). It is stored in Neon (small `app_settings` table,
created automatically on the first save), so it survives redeploys and is used by the daily automatic fetch, the
manual Fetch Data and Archive. `FETCH_DAYS` in `.env` is now only the default until someone saves a value.
Reducing the days deletes the older rows at the next fetch or Archive (the page asks for confirmation first);
increasing it needs a Fetch Data run to load the extra days (**Save & Fetch Data** does both).

`FETCH_DAYS=40` and `FETCH_END_OFFSET_DAYS=0` give: from = today - 39 days, to = today.
Example (6 Oct 2026): 28 Aug 2026 .. 6 Oct 2026. Set `FETCH_END_OFFSET_DAYS=1` to end yesterday instead.

## Tables
`kollam, alappuzha, kannur, nagpur, hyderabad, palakkad, trivandrum, manjeri_fr, manjeri, kuttiyadi,
kasargod, marthandam, tirur, head_office, hu_manjeri, merchx_manjeri, kozhikode, thrissur, manjeri_r_d,
bangalore, fco_manjeri, alims_bangalore, alims_kozhikode, alims_ernakulam, alims_manjeri` - unique on
(`attendance_date`, `employee_code`).

Normal ESSL location -> table mapping lives in `db.py` (`LOCATION_MAP`). ALIMS dropdown locations map to
source-specific `alims_*` tables in `data_fetch.py`. Dashboard branch names are built per row from the table
and the Company column (e.g. `manjeri` + company ALIMS -> `ALIMS MANJERI`); `head_office`,
`manjeri_r_d`, `manjeri_fr`, `fco_manjeri` keep their plain names.

## API
Same routes as before. `GET /api/sync` and `POST /api/refresh` re-read Neon; `POST /api/developer/archive`
runs the cleanup; `POST /api/developer/fetch-data` streams the ESSL fetch log.

## User access
Developers can manage users from **Users & Access**. Business-role users can add branch users only
within their assigned business; they cannot edit or delete accounts. For the `branch` role, select a
business first and then choose one of that business's branches. Branch access is enforced by the server
on branch listing and attendance-data APIs. Visible report tabs, PDF downloads, and date access can be
configured independently.

## Dashboard (landing page)
The app now opens on **Dashboard**: summary cards (present, absent, late, left early, peak punch-in / punch-out),
the punch-in and punch-out charts, a present/absent donut, and key insights. It follows the slicers (Business Name, Location Type, Branch, Date) and uses
the same rules the former Punch-in / Punch-out reports used, so the numbers match. Files: `static/js/dashboard.js`,
`static/css/dashboard.css`, and the `#dashboard` section in `templates/index.html`. It is shown to every user
who has the "Dashboard & Punch Reports" (`punchin`) permission. The top **Refresh** button reloads the open view.