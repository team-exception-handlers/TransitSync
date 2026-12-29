# AI contribution: 50% or more AI-generated
"""Measure uncached API runs and profile the complete station-view response.

The API is synchronous: backend response time is a lower bound on browser
click-to-display latency. Results time starts when run_scenario returns and
ends after HTTP serialization; rendering and transport are outside this probe.
No production settings, cache policy, or response fields are changed.
perf_counter measures elapsed wall time, including I/O and serialization, rather
than just CPU time. Each fresh application excludes cache hits between samples.
The worker-thread profile is separate from these timings because tracing itself
adds substantial overhead. Response hashes and optional full captures protect
output equivalence independently of any timing target.
Comparison timing includes both complete service calls and their adaptation.
The individual simulator durations make that extra work visible; results_s
starts only after the final simulator returns, so it is not a sum of both
subruns' result-preparation phases. Captured logs belong to that final subrun.
"""

import argparse
import cProfile
import ctypes
import hashlib
import json
import os
import platform
import shutil
import statistics
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from dataclasses import replace
from datetime import time
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path
from time import perf_counter
from unittest.mock import patch

from fastapi.testclient import TestClient

import api.simulation_run as simulation_run
from api.main import create_app
from simulator.control.strategies import STRATEGIES


def _peak_memory_bytes():
    """Return the process high-water RSS, without a profiling dependency.

    Windows exposes this through PSAPI; Linux reports KiB through getrusage.
    macOS reports bytes. These are process peaks, not allocation snapshots.
    """
    if platform.system() != "Windows":
        import resource

        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return peak if platform.system() == "Darwin" else peak * 1024

    class MemoryCounters(ctypes.Structure):
        _fields_ = [("size", ctypes.c_ulong), ("faults", ctypes.c_ulong)] + [
            (name, ctypes.c_size_t)
            for name in (
                "peak",
                "working",
                "qpeak",
                "q",
                "ppeak",
                "p",
                "page",
                "pagepeak",
            )
        ]

    counters = MemoryCounters()
    counters.size = ctypes.sizeof(counters)
    handle = ctypes.c_void_p(ctypes.windll.kernel32.GetCurrentProcess())
    success = ctypes.windll.psapi.GetProcessMemoryInfo(
        handle, ctypes.byref(counters), counters.size
    )
    if not success:
        raise ctypes.WinError()
    return counters.peak


@contextmanager
def _client_without_background_work():
    """Yield a test client for a new app whose startup work never runs.

    The app's lifespan starts 21 sensitivity runs in the background (#514).
    Inside ``with TestClient(...)`` they ran alongside the timed request,
    competed with it for the CPU and were counted as its simulations, and
    leaving the block waited for all of them. Without ``with`` the lifespan
    never starts, so the lifespan's other job, stopping the comparison
    worker pool, happens here instead. This measures a server that has
    finished its startup work, not one in its first minute.
    """
    app = create_app()
    # no `with` on purpose, see above
    client = TestClient(app)
    try:
        yield client
    finally:
        client.close()
        if app.state.run_pool is not None:
            app.state.run_pool.shutdown()


def _checked_capture(capture, *, compare, changed):
    """Reject unsupported options and return the capture folder, or None."""
    if compare and changed:
        raise ValueError(
            "comparison measurements require fresh settings, without changed"
        )
    if capture is None:
        return None
    # Python callers must obey the same artifact boundary as the CLI.
    capture = capture.resolve()
    if not capture.is_relative_to(Path.cwd().resolve()):
        raise ValueError("capture must be inside the repository")
    return capture


def _request_settings(strategy, *, changed):
    """Build the request body; a changed run uses a different maximum hold."""
    settings = {
        "connection_id": "mcgill-rem-green",
        "strategy": strategy,
        "max_hold_time": 120 if changed else 300,
    }
    if strategy == "adaptive":
        settings["irregularity_threshold"] = 0.2
    return settings


def _full_service_day(scenario, dataset):
    """Override only this experiment's immutable scenario after validation.

    The feed boundary includes after-midnight GTFS departures. Keep the
    original date and timezone so the selected service remains unchanged.
    """
    end_s = dataset.service_day_end_s_by_interchange[scenario.interchanges[0]]
    return replace(
        scenario,
        duration_s=end_s,
        start_time=time(),
        resolved_start=scenario.resolved_start.replace(
            hour=0, minute=0, second=0, microsecond=0
        ),
    )


def _copy_run_logs(result, capture):
    """Keep the exact event and decision logs for regression QA."""
    capture.mkdir(parents=True, exist_ok=True)
    for source in (result.events_path, result.decisions_path):
        shutil.copyfile(source, capture / source.name)


@contextmanager
def _instrumented_service(timing, *, full_day, capture, profiler):
    """Patch the service and runner to record one request's inputs and timings."""
    service_class = simulation_run.SimulationRunService
    original_load, original_run = (
        service_class._load_scenario,
        simulation_run.run_scenario,
    )
    original_service_run = service_class.run

    def load(service, *args, **kwargs):
        """Record the scenario used, widened to the full day when asked."""
        scenario = original_load(service, *args, **kwargs)
        if full_day:
            scenario = _full_service_day(scenario, service._dataset)
        timing["duration_s"] = scenario.duration_s
        timing["scenario"] = scenario.to_dict()
        return scenario

    def run(*args, **kwargs):
        """Mark completion before playback adaptation starts, in seconds.

        Copying optional regression artifacts is excluded from the results
        phase; capture runs are separate from the published latency samples.
        """
        started = perf_counter()
        result = original_run(*args, **kwargs)
        timing.setdefault("simulation_runs_s", []).append(perf_counter() - started)
        if capture is not None:
            _copy_run_logs(result, capture)
        timing["completed_at"] = perf_counter()
        return result

    def service_run(service, request):
        """Profile the actual endpoint worker, including its response cache dump."""
        # FastAPI executes synchronous routes in a worker thread. Start cProfile
        # there; profiling the TestClient caller would miss the simulation.
        if profiler is not None:
            return profiler.runcall(original_service_run, service, request)
        return original_service_run(service, request)

    with (
        patch.object(service_class, "_load_scenario", load),
        patch.object(simulation_run, "run_scenario", run),
        patch.object(service_class, "run", service_run),
    ):
        yield


def _timed_post(client, endpoint, settings, timing, *, changed):
    """Send the measured request and return it with its start and finish times."""
    if changed:
        # Prime this same service with the previous settings;
        # time only the different, uncached parameter request.
        previous = {**settings, "max_hold_time": 300}
        client.post("/simulation/run", json=previous).raise_for_status()
        timing["simulation_runs_s"] = []
    started = perf_counter()
    response = client.post(endpoint, json=settings)
    finished = perf_counter()
    return response, started, finished


def measure(
    strategy,
    *,
    full_day=False,
    capture=None,
    changed=False,
    profiler=None,
    compare=False,
):
    """Return seconds and response fingerprint for one fresh, uncached request.

    A full service day starts at midnight and runs to the feed's last service
    time, even past 24:00, without changing the API's one-hour default.
    Optional capture preserves exact logs and response bytes for regression QA.
    ``compare`` measures the fresh baseline-plus-selected comparison request;
    results_s covers preparation after its final simulation completes.
    """
    capture = _checked_capture(capture, compare=compare, changed=changed)
    timing = {}
    endpoint = "/simulation/passenger-comparison" if compare else "/simulation/run"
    settings = _request_settings(strategy, changed=changed)
    # Construct static configuration before timing a user's request; a new app
    # prevents result-cache hits from masquerading as faster simulation work.
    with _instrumented_service(
        timing, full_day=full_day, capture=capture, profiler=profiler
    ):
        setup_started = perf_counter()
        with _client_without_background_work() as client:
            timing["application_setup_s"] = perf_counter() - setup_started
            response, started, finished = _timed_post(
                client, endpoint, settings, timing, changed=changed
            )
    response.raise_for_status()
    if capture is not None:
        (capture / "response.json").write_bytes(response.content)
    return {
        "strategy": strategy,
        "endpoint": endpoint,
        "settings": settings,
        "scenario": timing["scenario"],
        "duration_s": timing["duration_s"],
        "application_setup_s": timing["application_setup_s"],
        "request_s": finished - started,
        "simulation_s": sum(timing["simulation_runs_s"]),
        "simulation_runs_s": timing["simulation_runs_s"],
        "results_s": finished - timing["completed_at"],
        "response_bytes": len(response.content),
        "response_sha256": hashlib.sha256(response.content).hexdigest(),
        "peak_memory_bytes": _peak_memory_bytes(),
    }


def source_metadata():
    """Identify dirty benchmark sources as well as HEAD, without reading secrets.

    Only source/config and dependency manifests enter the fingerprint. Ignored
    artifacts, environment files and local raw data never enter the report.
    """
    names = (
        subprocess.check_output(
            ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"]
        )
        .decode()
        .split("\0")
    )
    digest = hashlib.sha256()
    for name in sorted(set(names)):
        path = Path(name)
        allowed = (
            path.suffix in (".py", ".toml", ".lock")
            or name in ("requirements.in", "requirements.txt", "requirements-dev.txt")
            or name.startswith("config/")
        )
        if allowed and not path.name.startswith(".env") and path.is_file():
            digest.update(name.encode() + b"\0" + path.read_bytes() + b"\0")
    return {
        "commit": subprocess.check_output(
            ["git", "rev-parse", "HEAD"], text=True
        ).strip(),
        "working_tree_dirty": bool(
            subprocess.check_output(["git", "status", "--porcelain"])
        ),
        "source_sha256": digest.hexdigest(),
        "dependencies": {
            name: _installed_version(name) for name in ("numpy", "numba", "llvmlite")
        },
    }


def _installed_version(name):
    """Return a package's installed version, or None when it is not installed.

    Numba and llvmlite are optional until compiled code is added, so their
    absence is recorded rather than stopping every measurement.
    """
    try:
        return version(name)
    except PackageNotFoundError:
        return None


def startup_seconds():
    """Time importing the API in fresh interpreters, in seconds.

    ``api.main`` builds its application at import, which loads committed data
    and prepares any compiled code. The in-process ``application_setup_s``
    cannot see that cost because this script has already imported the module.
    When Numba is installed, ``warm_cache`` reuses its on-disk cache, as a
    restarted server would, and ``cold_cache`` points it at an empty folder, as
    a first deployment would. Without Numba both are plain import timings.
    """
    code = (
        "import time; started = time.perf_counter(); import api.main; "
        "print(time.perf_counter() - started)"
    )
    result = {}
    with tempfile.TemporaryDirectory() as empty_cache:
        for label, extra in (
            ("cold_cache_import_s", {"NUMBA_CACHE_DIR": empty_cache}),
            ("warm_cache_import_s", {}),
        ):
            output = subprocess.check_output(
                [sys.executable, "-c", code], env={**os.environ, **extra}, text=True
            )
            result[label] = float(output.strip().splitlines()[-1])
    return result


def main():
    """Print individual timings, median/range, environment and optional profile.

    Run as python -m scripts.benchmark_simulation from the repository root.
    Profiling is a separate run so its overhead never enters the baseline.
    Every completed sample is kept, including slow ones; median and range use
    the same raw observations printed to stdout and saved for later review.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--strategy", choices=STRATEGIES.names(), required=True)
    parser.add_argument("--repeats", type=int, default=5)
    parser.add_argument("--full-day", action="store_true")
    parser.add_argument("--changed", action="store_true")
    parser.add_argument("--capture", action="store_true")
    parser.add_argument("--profile", action="store_true")
    parser.add_argument("--compare", action="store_true")
    parser.add_argument("--startup", action="store_true")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error("--repeats must be positive")
    if args.compare and args.changed:
        parser.error("--compare measures fresh pairs; use --changed for single runs")
    root = Path.cwd().resolve()
    output = args.output.resolve()
    if not output.is_relative_to(root):
        parser.error("--output must be inside the repository")
    output.mkdir(parents=True, exist_ok=True)
    # Fingerprint sources before any work and again after the last artifact, so
    # an edit made while a long benchmark runs is reported, not hidden.
    source_before = source_metadata()
    measurements = []
    for index in range(args.repeats):
        result = measure(
            args.strategy,
            full_day=args.full_day,
            changed=args.changed,
            compare=args.compare,
        )
        measurements.append(result)
        print(json.dumps({"repeat": index + 1, **result}), flush=True)
        # Preserve completed observations even if a later expensive run is
        # interrupted. These are raw measurements, never substituted estimates.
        (output / "samples.json").write_text(
            json.dumps(measurements, indent=2) + "\n", encoding="utf-8"
        )
    summary = {
        "python": platform.python_version(),
        "platform": platform.platform(),
        **source_before,
        "measurements": measurements,
        "median_s": statistics.median(r["request_s"] for r in measurements),
        "range_s": [
            min(r["request_s"] for r in measurements),
            max(r["request_s"] for r in measurements),
        ],
    }
    if args.startup:
        summary["startup"] = startup_seconds()
    if args.profile:
        profiler = cProfile.Profile()
        started = perf_counter()
        profiled = measure(
            args.strategy,
            full_day=args.full_day,
            changed=args.changed,
            profiler=profiler,
            compare=args.compare,
        )
        summary["profiled_s"] = perf_counter() - started
        summary["profiled_request_s"] = profiled["request_s"]
        summary["profile_overhead_ratio"] = profiled["request_s"] / summary["median_s"]
        profiler.dump_stats(output / "run.pstats")
    if args.capture:
        measure(
            args.strategy,
            full_day=args.full_day,
            changed=args.changed,
            capture=output / "contract",
            compare=args.compare,
        )
    # Checked after the optional startup, profile and capture runs as well, so
    # every artifact in this folder is attributed to the same source.
    summary["source_unchanged_during_run"] = (
        source_metadata()["source_sha256"] == source_before["source_sha256"]
    )
    (output / "measurements.json").write_text(
        json.dumps(summary, indent=2) + "\n", encoding="utf-8"
    )
    print(json.dumps(summary), flush=True)


if __name__ == "__main__":
    main()
