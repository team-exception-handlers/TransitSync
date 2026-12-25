# TransitSync

[![Continuous Integration](https://github.com/team-exception-handlers/TransitSync/actions/workflows/ci.yml/badge.svg)](https://github.com/team-exception-handlers/TransitSync/actions/workflows/ci.yml)
[![Frontend CI](https://github.com/team-exception-handlers/TransitSync/actions/workflows/web.yml/badge.svg)](https://github.com/team-exception-handlers/TransitSync/actions/workflows/web.yml)
[![Docker Compose CI](https://github.com/team-exception-handlers/TransitSync/actions/workflows/docker.yml/badge.svg)](https://github.com/team-exception-handlers/TransitSync/actions/workflows/docker.yml)
[![Security scan](https://github.com/team-exception-handlers/TransitSync/actions/workflows/security.yml/badge.svg)](https://github.com/team-exception-handlers/TransitSync/actions/workflows/security.yml)
[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=team-exception-handlers_TransitSync&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=team-exception-handlers_TransitSync)

Pull requests to `main` run these GitHub Actions workflows:

| Workflow | What it checks |
|---|---|
| [Continuous Integration](.github/workflows/ci.yml) | Python tests with coverage (pytest and Hypothesis), lint and formatting (ruff), SonarQube scan |
| [Frontend CI](.github/workflows/web.yml) | ESLint, Vitest tests, TypeScript type check and production build for `web/` |
| [Docker Compose CI](.github/workflows/docker.yml) | Builds both containers, starts them and checks the backend health endpoint and the front end page |
| [Security scan](.github/workflows/security.yml) | Known vulnerabilities in the Python packages (pip-audit) and the front end packages (npm audit), on every pull request and weekly |

[Dependabot](.github/dependabot.yml) opens a weekly pull request when a Python, npm, Docker or GitHub Actions dependency has a newer version.

## Release demos

| Release | Demo video | Release notes |
|---|---|---|
| Release 1 | [Recorded Presentation](https://1drv.ms/v/c/44ad8ea29acb7bf5/IQAXPbx3spOTSbwqgY7HggGNASzoGT_PsayHJIYYqBVG5Lc?e=xyOg6G) | [Release 1 notes](https://github.com/team-exception-handlers/TransitSync/releases/tag/Release_1) · [Slides](https://docs.google.com/presentation/d/10ll2VH4cBHSkHh4KYiL8QeMqWpek6zDXyl2MctDgDbE/edit?usp=sharing) |

Iteration release notes: [Iteration 1](https://github.com/team-exception-handlers/TransitSync/releases/tag/Iteration_1), [Iteration 2](https://github.com/team-exception-handlers/TransitSync/releases/tag/Iteration_2), [Iteration 3](https://github.com/team-exception-handlers/TransitSync/releases/tag/Iteration_3), [Iteration 5](https://github.com/team-exception-handlers/TransitSync/releases/tag/Iteration_5), [Iteration 6](https://github.com/team-exception-handlers/TransitSync/releases/tag/Iteration_6).

## Project summary

TransitSync is a simulation and decision-support tool that tests whether briefly holding a Montréal Metro or REM train at an interchange (a station where riders change lines) helps more people than it hurts. When a REM train arrives, transferring passengers can miss the connecting Metro by a few seconds and then wait a full headway (the time between two trains on the same line) for the next one. Holding the Metro saves them that wait, but it delays everyone already on board and can push back the trains behind it. TransitSync simulates trains and passengers at three interchanges (Gare Centrale / Bonaventure, McGill and Édouard-Montpetit) using real REM and STM schedules, compares holding strategies such as no control, schedule-based holding, headway regulation and connection protection, and replays every decision in a web view so transit planners can see why a train was held or released. It is a one-year SOEN 490 capstone project at Concordia University, built by The Exception Handlers.

## Developer getting started guide

### Prerequisites

| Tool | Version | Needed for |
|---|---|---|
| [Git](https://git-scm.com/) | Any recent version | Cloning the repo |
| [Docker Desktop](https://www.docker.com/products/docker-desktop/) with Docker Compose | Any recent version | Option A (quickest way to run) |
| [Python](https://www.python.org/downloads/) | 3.12 or newer | Option B, running the Python tests |
| [Node.js](https://nodejs.org/) | 22.22.2 or newer | Option B, running the front end tests |

The simulator reads its schedules from files committed in `config/`, so a Supabase account is **not** needed to run the app or the tests. Supabase is only used to re-extract schedule data (see [Supabase and GTFS data](#supabase-and-gtfs-data-optional)).

### 1. Clone the repository

```powershell
git clone https://github.com/team-exception-handlers/TransitSync.git
cd TransitSync
```

### 2. How to run

#### Option A: Docker (quickest)

```powershell
docker compose up --build
```

The first build downloads the base images and installs the pinned dependencies, so it takes a few minutes. When both services are healthy, open:

| Service | URL |
|---|---|
| Front end | <http://localhost:5173> |
| Backend health check | <http://localhost:8000/health> |
| Interactive API documentation (Swagger) | <http://localhost:8000/docs> |

##### How Compose connects the services

An **image** is the built package described by a Dockerfile; a **container** is a running instance of that image. The `backend` image is built from the repository-root `Dockerfile` and runs the API and simulator. The `frontend` image is built from `web/Dockerfile` and serves the compiled React app with nginx.

Compose creates a private bridge network for the project, where containers can find one another by service name. The browser runs outside that network, so it uses the published host ports: `localhost:8000` for the API and `localhost:5173` for the web app (mapped to port 8080 inside the frontend container).

The Compose file declares **no volumes**. Configuration files are copied into the backend image, while run results are held in API memory; recreating a container does not preserve its writable container layer. Backend settings are passed explicitly through Compose, using the shell environment or a local `.env` value when present and a default when it is not.

Both services define health checks. `docker compose up --wait` waits for them to become healthy; if startup fails, `docker compose ps` shows service state and `docker compose logs backend frontend` shows their output. `docker compose down` stops and removes the containers and project network; it leaves built images available for a later start.

If `docker compose up` reports that it cannot connect to the Docker API or that a named pipe is missing, start Docker Desktop and wait until `docker info` reports a server version. The Docker CLI and Compose plugin can be present while the Docker Engine is stopped; `docker compose config --quiet` can still validate the file without a running engine.

Press `Ctrl+C` to stop. To run in the background and wait for health checks, use `docker compose up --build --detach --wait`; stop with `docker compose down`.

The Docker front end is built without an API address, so it only replays the bundled sample runs and the **Run scenario** button is disabled. To run live simulations from the browser, keep the backend running in Docker and start the front end with Option B, step 3.

If the Docker Desktop builder fails with `exec format error`, use a separate BuildKit builder:

```powershell
docker buildx create --name transitsync-builder --driver docker-container
docker compose build --builder transitsync-builder
docker compose up --detach
```

#### Option B: Run locally (for development)

This option runs the backend and front end in two terminals, with live reload on both.

**Step 1. Python environment** (from the repository root, once):

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements-dev.txt
```

On macOS or Linux, use `python3.12 -m venv .venv` and `source .venv/bin/activate`. In VS Code, choose `.venv` through **Python: Select Interpreter**. Always run Python tools from the virtual environment, since a system Python will not have the project dependencies.

**Step 2. Start the backend** (terminal 1, repository root, virtual environment active):

```powershell
python -m uvicorn api.main:app --reload --log-config config/logging.json
```

`--log-config` makes the `api` and `simulator` info lines show in the terminal, the same as in Docker.

The API runs at <http://localhost:8000> and its documentation at <http://localhost:8000/docs>.

**Step 3. Start the front end** (terminal 2):

```powershell
cd web
npm ci
Copy-Item .env.example .env
```

Open `web/.env` and set `VITE_API_URL=http://localhost:8000`, then run:

```powershell
npm run dev
```

Open <http://localhost:5173>. Set `VITE_API_URL=http://127.0.0.1:8000` before starting Vite to enable the Run scenario button. Without `VITE_API_URL`, the front end still starts but only replays bundled sample runs.

### 3. Using the app

1. Pick an interchange connection (Gare Centrale / Bonaventure, McGill or Édouard-Montpetit)
2. In **Run settings**, pick a time-of-day preset or a prepared example, then choose a strategy, the maximum hold, the prediction error, the transfer volume, the train frequency, the onboard load, the walking time, a disruption and the run length (one hour or a full service day)
3. Press **Run scenario**. The backend simulates the chosen window and the station view replays trains, transferring passengers and each hold decision, with a summary of the results

> **Hold limits are illustrative.** The hold limits and rule checks are illustrative. They are not calibrated to STM or REM safety regulations and must be checked against the real system before any use. The app shows the same notice next to the operating rules and the results.

Open **Results** to see the time-of-day chart. Use **Statistic** to switch between
connection counts, transferring passengers, average transfer time, and average
delay. The chart shows the part of each service period covered by your run. A
dash means there is no value to display; zero is shown as zero.
Use **Time band** to select one simulated period and see all its statistics.
Choose **All periods** to restore the full breakdown.

The same run can be started without the front end from the Swagger page with `POST /simulation/run`, for example:

```json
{
  "connection_id": "mcgill-rem-green",
  "strategy": "connection_protection",
  "max_hold_time": 120,
  "error_magnitude": 1,
  "preset": "weekday_morning",
  "transfer_volume": 40,
  "disruption_enabled": false
}
```

Valid connection IDs are `gare_centrale_bonaventure-rem-orange`, `mcgill-rem-green` and `edouard_montpetit-rem-blue`, and `GET /connections` lists them. Valid strategies are `no_control`, `schedule_based`, `headway_regulation`, `connection_protection`, `rolling_horizon` and `adaptive`. Valid presets are `weekday_morning`, `weekday_afternoon`, `saturday_morning` and `sunday_morning`, and `GET /scenario/presets` lists them with their values. Any setting left out keeps the preset's value. Add `"run_length": "full_day"` for a full service day, which takes several minutes, so raise `TRANSITSYNC_RUN_TIMEOUT_S` first (see [Environment variables](#4-environment-variables)).

Copy the `run_id` from the run response into `GET /simulation/runs/{run_id}/results` in Swagger. The response contains `passenger_metrics`, the `time_series` delay buckets and hold markers, and `passenger_outcomes` for passenger-level charts. The API keeps the eight most recently used runs in memory. If a run was evicted or the API restarted, submit the same settings again to repopulate the cache.

`time_of_day_metrics` contains passenger statistics for every service period, including
periods with no transfers. Add `?band=midday` to that results URL to return only the
midday entry in the breakdown while keeping the run-wide totals and charts. The band
IDs are `early`, `am`, `midday`, `pm`, `evening`, and `late`.

### 4. Environment variables

| File | Variable | Purpose |
|---|---|---|
| `.env` (copy of `.env.example`) | `SUPABASE_DB_URL` | Supabase PostgreSQL connection string. Only needed for the data extraction scripts |
| `.env` | `SUPABASE_SSL_ROOT_CERT` | Optional path to the Supabase CA certificate |
| Process environment | `TRANSITSYNC_CORS_ORIGINS` | Comma-separated browser origins the API accepts. Defaults to `http://localhost:5173,http://127.0.0.1:5173` |
| Process environment | `TRANSITSYNC_MAX_CONCURRENT_RUNS` | Most simulation requests that run at once. One more gets HTTP 503. Defaults to `4` |
| Process environment | `TRANSITSYNC_RUN_REQUESTS_PER_MINUTE` | Most simulation requests one client can start in a minute. One more gets HTTP 429 with a `Retry-After` header. Defaults to `30` |
| Process environment | `TRANSITSYNC_RUN_TIMEOUT_S` | Seconds one simulation request may run before it is stopped with HTTP 504. Defaults to `120` |
| Process environment | `TRANSITSYNC_RUN_WORKERS` | Worker processes that run the holding and no-holding sides of a comparison at the same time. `0` runs both in the API process, one after the other. Set it from the CPUs the container may use, not the host's. Defaults to `2` |
| `web/.env` (copy of `web/.env.example`) | `VITE_API_URL` | Backend address for the front end, for example `http://localhost:8000` |

`.env` files are git-ignored. Never commit a real connection string or key. The API reads the `TRANSITSYNC_*` variables from the shell, not from `.env`; Docker Compose passes them to the backend container. The [Security wiki page](https://github.com/team-exception-handlers/TransitSync/wiki/Security#simulation-limits) explains the three simulation limits. To allow another origin in PowerShell:

```powershell
$env:TRANSITSYNC_CORS_ORIGINS = "http://localhost:5173,http://127.0.0.1:5173"
```

### 5. Running the tests and checks

These are the same checks CI runs. Python checks run from the repository root with the virtual environment active:

```powershell
pytest -v                 # all Python tests (unit, Hypothesis property, determinism, API)
pytest --cov              # with coverage
ruff check .              # lint, including complexity and function size limits
ruff format --check .     # formatting
pip-audit -r requirements.txt --require-hashes --disable-pip    # known vulnerabilities, Docker image packages
pip-audit -r requirements-dev.txt                               # known vulnerabilities, development tools
docker compose config     # validate the container configuration
```

Performance target tests are opt-in, so CI and a plain `pytest` skip them. They time uncached API requests against the targets on the Performance wiki page and print one table of results:

```powershell
pytest tests/performance -m performance
pytest tests/performance -m performance --performance-timeout=300
```

The second command increases the worker budget from 120 to 300 seconds for slower strategies, without changing the performance targets. The budget includes process startup and any priming run; a slow run may still time out. Keep `tests/performance` in the command so pytest loads the timeout option. The summary table prints without `-s`; add `-s` to show raw JSON timings for every completed measurement.

Front end checks run from `web/`:

```powershell
npm run lint              # ESLint
npm test                  # Vitest
npm run typecheck         # TypeScript
npm run build             # production build
npm audit --package-lock-only --audit-level=high   # known vulnerabilities in npm packages
```

### Supabase and GTFS data (optional)

GTFS (General Transit Feed Specification) is the standard file format agencies use to publish schedules. The raw REM and STM feeds are loaded into a Supabase PostgreSQL database, and the values the simulator needs (platforms, trips, headways) are extracted once into `config/reference_network/`. The simulator never reads GTFS at runtime.

Re-extracting the reference network is only needed when the feeds change. It requires read access to the team's Supabase project:

1. Copy `.env.example` to `.env` and fill in `SUPABASE_DB_URL` (ask a team member for access)
2. Run the extraction into a new folder inside `config/`:

```powershell
python -m scripts.extract_network --output-dir config/reference_network_new
```

The script writes `network.json` and a readable `report.md`, and refuses to overwrite existing output that differs. See the [Reading GTFS data](https://github.com/team-exception-handlers/TransitSync/wiki/Reading-GTFS-data) wiki page for the feed versions and table layout.

### Repository layout

| Path | Contents |
|---|---|
| `simulator/` | Python discrete-event simulator: event engine, trains, passengers, control strategies and safety rules |
| `api/` | FastAPI backend that validates run settings, runs simulations and returns station-view data |
| `web/` | React and TypeScript front end (Vite, Zustand, Canvas 2D station view) |
| `config/` | Committed reference network, station layouts and demo scenarios |
| `scripts/` | One-time GTFS extraction scripts that read from Supabase |
| `tests/` | pytest and Hypothesis tests, mirroring the source tree |
| `AI_USAGE.md` | Record of AI assistance per file and per pull request |

Detailed simulator internals are documented in the [Engine Core Developer Guide](https://github.com/team-exception-handlers/TransitSync/wiki/Engine-Core-Developer-Guide), and every formula is defined on [Mathematical Foundations](https://github.com/team-exception-handlers/TransitSync/wiki/Mathematical-Foundations).

### Contributing

1. Pick an issue from the [project board](https://github.com/orgs/team-exception-handlers/projects/5) and read its parent user story
2. Branch from `main` (for example `feature/<short-name>` or `fix/<short-name>`)
3. Add or update tests, and run the checks above before pushing
4. Open a pull request using the [PR template](.github/pull_request_template.md), including the AI declaration. All CI workflows must pass, and at least one teammate must approve (two for changes over 250 source lines)

**Project board:** <https://github.com/orgs/team-exception-handlers/projects/5>

## Wiki table of contents

**Project work**
- [Meeting Minutes](https://github.com/team-exception-handlers/TransitSync/wiki/Meeting-Minutes)
- [Sprint Summaries](https://github.com/team-exception-handlers/TransitSync/wiki/Sprint-Summaries)
- [Risks](https://github.com/team-exception-handlers/TransitSync/wiki/Risks)
- [Personas](https://github.com/team-exception-handlers/TransitSync/wiki/Personas)
- [Economic Impact](https://github.com/team-exception-handlers/TransitSync/wiki/Economic-Impact)
- [Budget](https://github.com/team-exception-handlers/TransitSync/wiki/Budget)
- [Missing Knowledge and Independent Learning](https://github.com/team-exception-handlers/TransitSync/wiki/Missing-Knowledge-and-Independent-Learning)

**Design and development**
- [Architecture](https://github.com/team-exception-handlers/TransitSync/wiki/Architecture)
- [Design Patterns](https://github.com/team-exception-handlers/TransitSync/wiki/Design-Patterns)
- [Infrastructure and Tools](https://github.com/team-exception-handlers/TransitSync/wiki/Infrastructure-and-Tools)
- [Naming Conventions](https://github.com/team-exception-handlers/TransitSync/wiki/Naming-Conventions)
- [Testing Plan and Continuous Integration](https://github.com/team-exception-handlers/TransitSync/wiki/Testing-Plan-and-Continuous-Integration)
- [Security](https://github.com/team-exception-handlers/TransitSync/wiki/Security)
- [Performance](https://github.com/team-exception-handlers/TransitSync/wiki/Performance)
- [Deployment](https://github.com/team-exception-handlers/TransitSync/wiki/Deployment)
- [Mockups](https://github.com/team-exception-handlers/TransitSync/wiki/Mockups)

**Technical reference**
- [Mathematical Foundations](https://github.com/team-exception-handlers/TransitSync/wiki/Mathematical-Foundations)
- [Engine Core Developer Guide](https://github.com/team-exception-handlers/TransitSync/wiki/Engine-Core-Developer-Guide)
- [Reading GTFS data](https://github.com/team-exception-handlers/TransitSync/wiki/Reading-GTFS-data)

**Responsibilities**
- [User Consent and License Agreement](https://github.com/team-exception-handlers/TransitSync/wiki/User-Consent-and-License-Agreement)
- [Legal and Ethical Issues](https://github.com/team-exception-handlers/TransitSync/wiki/Legal-and-Ethical-Issues)
- [Diversity Statement](https://github.com/team-exception-handlers/TransitSync/wiki/Diversity-Statement)

## Data credit

Schedule data from the Réseau express métropolitain (REM), https://rem.info, used under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Data has been processed and modified for this project.

Schedule data from the Société de transport de Montréal (STM), https://www.stm.info, used under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Data has been processed and modified for this project.

## Licence

Released under the [MIT License](LICENSE).

AI acknowledgement: existing README content was drafted with Claude and reviewed and edited by the team; the Docker Compose learning section was drafted with Copilot SDK in VS Code and is pending team review. AI use across the project is recorded in [AI_USAGE.md](AI_USAGE.md).
