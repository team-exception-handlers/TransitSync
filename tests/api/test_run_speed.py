# AI contribution: 50% or more AI-generated
"""A slowdown of the simulation fails CI (Release 1 feedback, testing).

The wiki targets (a run in 2 s, a full day in 30 s) live in the opt-in suite
``tests/performance``, which the weekly Performance workflow runs. Several are
not met yet, so they can't block pull requests. This test is the blocking
guard instead: one fixed one-hour run must stay under a budget set at about
twice its time on GitHub's runners, so only a real slowdown fails it, not the
usual run-to-run noise.
"""

import os
import time

from fastapi.testclient import TestClient

from api.main import create_app

# about 2x the CI time of this run. measured under `pytest --cov` (how ci.yml
# runs it), since coverage roughly doubles the time:
#   dev workspace, 2 cores: 4.3 to 4.7 s with coverage, 2.2 to 2.5 s without
#   github runner: 3.9 to 4.8 s under coverage (11.6 s and 14.3 s for all
#   three runs in the first two CI runs on PR #538)
# if you make the simulator faster on purpose, lower this so the guard keeps up
ONE_HOUR_RUN_BUDGET_S = 9.0
ATTEMPTS = 3
SETTINGS = {"connection_id": "mcgill-rem-green", "strategy": "no_control"}


def _time_one_fresh_run():
    """Seconds for one uncached one-hour run, with nothing else running."""
    # a new app each time so the result cache can't make it look fast.
    # no `with` on purpose: that would start the lifespan, which kicks off 21
    # background sensitivity runs that fight this run for the cpu
    client = TestClient(create_app())
    started = time.perf_counter()
    response = client.post("/simulation/run", json=SETTINGS)
    elapsed = time.perf_counter() - started
    response.raise_for_status()
    return elapsed


def _report(fastest_s, all_s):
    """Show the timings in the GitHub job summary, passing or failing."""
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if not summary:
        return
    runs = ", ".join(f"{s:.2f}" for s in all_s)
    with open(summary, "a", encoding="utf-8") as fh:
        fh.write(
            "### One-hour run speed guard\n\n"
            f"Fastest of {ATTEMPTS}: **{fastest_s:.2f} s** "
            f"(budget {ONE_HOUR_RUN_BUDGET_S:g} s). All runs: {runs} s.\n"
        )


def test_one_hour_run_stays_under_its_speed_budget():
    # fastest of a few tries: noise from the machine only ever adds time,
    # so the minimum is the closest thing to the code's real speed
    times = [_time_one_fresh_run() for _ in range(ATTEMPTS)]
    fastest = min(times)
    _report(fastest, times)

    assert fastest <= ONE_HOUR_RUN_BUDGET_S, (
        f"one-hour run took {fastest:.2f} s at best (runs: "
        f"{', '.join(f'{s:.2f}' for s in times)}), over the "
        f"{ONE_HOUR_RUN_BUDGET_S:g} s budget. Something made the simulation "
        "much slower. Profile it with: python scripts/benchmark_simulation.py "
        "--strategy no_control --profile --output benchmark.json"
    )
