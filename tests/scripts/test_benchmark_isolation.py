# AI contribution: 50% or more AI-generated
"""Benchmark measurements time only the request they were asked to time.

Since #514 every app start launches 21 sensitivity runs in the background, and
the benchmark started the app with its lifespan, so those runs competed with
the timed request for the CPU and were counted as its simulations. A later
background run also overwrote the "simulation finished" timestamp, which made
``results_s`` negative. These tests run real one-hour simulations (a few
seconds each), so a measurement that picks up other work fails them.
"""

from scripts.benchmark_simulation import measure


def _check_timing(result):
    # results_s is the time from the last simulation finishing to the end of
    # the response, so it has to fit inside the request, and can't be negative
    assert 0 <= result["results_s"] <= result["request_s"], result
    assert result["simulation_s"] <= result["request_s"], result


def test_single_run_counts_only_its_own_simulation():
    result = measure("no_control")

    # one request, one simulation: anything more came from somewhere else
    assert len(result["simulation_runs_s"]) == 1, result["simulation_runs_s"]
    _check_timing(result)


def test_comparison_counts_both_of_its_sides():
    # /simulation/passenger-comparison runs the strategy and no control one
    # after the other. with no_control both sides are the same run, so use a
    # strategy that actually holds to get two
    result = measure("schedule_based", compare=True)

    assert len(result["simulation_runs_s"]) == 2, result["simulation_runs_s"]
    _check_timing(result)
