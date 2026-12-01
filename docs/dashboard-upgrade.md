# Dashboard upgrade — setup and recovery

This update builds on Parth's SQLite commit `0dbf6b1` and incorporates the November 30 `main` at `13da138e4f38e67a51d44ce1c04d0d73aa5bf390`, including the team's YOLO26 update and Andy's documentation. The original Downloads clone and inherited ZIP are untouched. Merging source code does not deploy a hosted website.

## Preview without a Pi or backend

Use a separate clone and Node 22.18+ (Node 24 recommended):

```sh
git clone https://github.com/pks0916/senior-design.git bear-be-gone-review
cd bear-be-gone-review/frontend
npm ci
npm run dev
```

Open the address printed by Vite and append `?demo=1` (normally `http://127.0.0.1:5173/?demo=1`). Sample mode needs no backend, camera, model download, or GPIO hardware. Synthetic reviews last only for the current browser session. A localhost URL is not a shared hosted website: each teammate runs this preview on their own computer.

![Field-station overview](preview-images/field-station.jpg)

![Sponsor-facing progress comparison](preview-images/project-progress.jpg)

## Returning to the previous version

The pre-merge team version is preserved at commit `13da138e4f38e67a51d44ce1c04d0d73aa5bf390`. A separate ZIP and a local `backup/main-before-dashboard-2026-11-30-13da138` branch capture that state, including the latest teammate changes. To inspect the old source without changing current work, use a separate clone checked out at that commit. If a shared rollback is needed after merging, revert the dashboard merge with a new pull request rather than rewriting `main` history.

The inherited October archive and the before-dashboard ZIP are separate local recovery copies; neither is added to this repository. Git tracks source code, not runtime SQLite databases or uploaded images. Keep real runtime data backed up separately before testing the backend against it.

## Features

1. **Monitoring overview:** new responsive layout, latest saved capture, event count, bear classifications over the last day, and an hourly activity chart. Saved images are clearly distinguished from video.
2. **Persistent history:** the dashboard reads SQLite instead of relying on one browser's last 15 events. Search animal names or stored timestamps; filter by animal, confidence, last day/week, or a custom local date range. Results are paginated, newest capture first.
3. **Filtered CSV export:** exports every matching event, beyond the visible page. Spreadsheet formula characters are escaped.
4. **Event details:** image, full capture time and browser timezone, classification, confidence, and explicitly unconfirmed deterrent status. Missing images do not hide their records.
5. **System status:** distinguishes server connection from fresh Pi telemetry. Reports become overdue after 45 seconds. Shows CPU, memory, storage, elapsed uptime, and command listeners; missing readings remain unknown.
6. **Manual controls:** confirmation dialogs, server response feedback, response timeouts, and a short browser cooldown. Live controls require a socket, fresh telemetry, and a command listener. Queuing is not described as physical activation.
7. **Sample mode:** `?demo=1` uses synthetic browser-only events and a locally drawn illustration. A persistent banner identifies them. Preview controls send no commands; samples never enter SQLite.

## Backend and compatibility

Added read endpoints: `/api/detections`, `/api/detections/summary`, `/api/detections/export.csv`, and `/api/status`.

The existing upload, telemetry, Socket.IO, static-image, latest-detection, and command-stream routes remain. SQLite is now canonical for dashboard reads. CSV/text logs are still written for compatibility. **Old CSV and browser-local history are not automatically imported.** `/api/detection` now returns 404 if SQLite has no records.

Socket detection updates add IDs and capture timestamps, retain animal/confidence/image fields, use relative image URLs, and report deterrent status as unconfirmed. Successful uploads still return HTTP 201 and duplicate events 200, as expected by the Pi. The upload response now contains an `event` object; external clients depending on the old top-level metadata need adjustment. Manual commands retain the inherited event name and add a request ID to match responses.

The web server creates its image directory, anchors data paths, validates PNG/JPEG bytes, limits uploads to 8 MB, validates confidence/timestamps, preserves duplicate and filename protection, and removes a new image after a database-write failure. SQLite connections close after use. Legacy log writes use a lock; their failures do not hide a stored event. Stream cleanup no longer removes a newer connection with the same ID. Queues are bounded.

`socket.io-client` is now declared in the frontend package. Compatible dependency updates cleared the audit findings encountered during installation. Camera code, weights, detection classes, and GPIO settings were not changed.

## Run locally

Use Python 3.10+ and Node 22.18+ (tests use Node's TypeScript support). Tested here with Python 3.14 and Node 24.3.

From the repository root:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements-web.txt
PORT=5060 .venv/bin/python backend/webserver.py
```

In a second terminal:

```sh
cd frontend
npm ci
VITE_PROXY_TARGET=http://127.0.0.1:5060 npm run dev -- --port 5173
```

Open `http://127.0.0.1:5173/?demo=1` for samples or `http://127.0.0.1:5173/` for saved detections. The author’s review server uses a separate `work/preview-data/` directory outside this repository for its database and images; it does not use or modify the original project’s runtime data.

The web-only dependency file avoids loading camera/model/GPIO packages. `frontend/.env.example` documents server/proxy configuration. Development requests and Socket.IO are proxied to Flask. A production build needs equivalent routing or `VITE_API_URL`. Local startup uses loopback and disables debug.

## Verification

```sh
.venv/bin/python -m unittest discover -s backend/tests -v
cd frontend
npm test
npm run build
```

16 backend tests cover fresh startup, upload/retrieval, duplicate protection, conflicts, invalid input, database-failure cleanup, search/date filters/pagination, summary counts, full filtered exports, telemetry, shared history, socket events, mocked commands, and stream cleanup. Eight frontend tests cover combined filters, date boundaries, stale telemetry, uptime, image URLs, CSV escaping, and summaries.

Browser review includes filtering, pagination, event details, CSV download, preview control confirmation, device health, live empty state, and responsive navigation. No physical Pi, camera, deterrent, wildlife accuracy, or deployment was tested.

## Remaining work

Authentication, production deployment, device-generated event IDs, physical command acknowledgments, persistent upload retries, image retention, and multi-device telemetry ownership remain separate tasks. A browser cooldown is not server-side rate limiting. Image and database writes remain separate; crash recovery and simultaneous uploads need further work. Runtime telemetry and command connections reset at server restart. Historical timestamps without an offset are interpreted in server local time when serialized; existing database rows are not migrated. Review API compatibility and deployment with teammates before using real devices or exposing the server remotely.

## Second design pass: team identity and capture review

The November 27 second pass replaces the first preview's blue-gray visual system with a forest-green field-station identity: warm paper backgrounds, a serif wordmark and headings, contour graphics, clearer hierarchy, larger text, stronger contrast, and responsive navigation. The project name remains Bear-Be-Gone.

A new capture-review workflow records `pending`, `confirmed_bear`, or `not_bear`, an optional note (up to 2,000 characters), and the saved review time. These fields are added to existing databases without replacing detections or changing their original model label/confidence. A pending-review count and queue shortcut help users find the next capture to inspect. Human-review filters and search over review notes support investigation of repeated mistakes. The CSV export includes the reviews and notes. Saving a review broadcasts a refresh to other dashboards. Review results are observations, not an accuracy benchmark or an audit trail; there is no reviewer authentication and the most recent saved edit wins.

`PATCH /api/detections/<id>/review` validates and saves the review. Sample-mode reviews stay in browser memory for the current preview session and never enter the real database. They reset on a full reload.

The new **Our progress** page compares inherited behavior with the current working preview, credits the inherited project, identifies CSE/ECE and the sponsor, and separates software improvements from field validation still needed. A print-friendly summary is available through the browser print command. Nothing in that page claims successful wildlife detection, deterrence, or deployment.

Validation now includes 16 backend tests and 8 frontend tests. New coverage verifies additive migration of the original database schema, saved reviews across clients, review validation/reset, filtering and CSV export of reviews, note search, and preservation of the original model prediction. Browser checks exercise the review form, saved-note feedback, review-status filters, queue count updates, the sponsor comparison, and phone/tablet/desktop layouts.
