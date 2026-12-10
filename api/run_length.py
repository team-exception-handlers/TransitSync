# AI contribution: 50% or more AI-generated
"""Run length choice for API runs (US-8.1, Task 8.1.3, #452).

A run covers either the scenario's own one-hour window or the full service
day. The full day starts at 05:30 and lasts 20.5 hours, to 02:00 the next
morning. On every service date of the reference network the first train
reaches a platform after 05:30 and the last one leaves before 01:46, so
every train of the day is inside the window.
"""

from typing import Literal

from simulator.scenario import DatasetMetadata, Scenario, with_window

RunLength = Literal["one_hour", "full_day"]

FULL_DAY_START = "05:30:00"
FULL_DAY_DURATION_S = 73800


def apply_run_length(
    scenario: Scenario, run_length: RunLength, dataset: DatasetMetadata
) -> Scenario:
    """Return the scenario with the window ``run_length`` asks for.

    One hour keeps the scenario as it is. Full day moves it to 05:30 to 02:00
    through ``with_window``, so the scenario checks (dataset coverage,
    overnight service, workload cap) see the new window.
    """
    if run_length == "one_hour":
        return scenario
    return with_window(scenario, FULL_DAY_START, FULL_DAY_DURATION_S, dataset)
