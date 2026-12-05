# AI contribution: 50% or more AI-generated
"""Simulation runner: runs one scenario from start to end and writes its output.

Implements US-1.1 (Deterministic event engine), Task 1.1.6 (#99).

The runner only wires things together, so it depends on small interfaces
rather than on concrete classes that other tasks provide:

- ``Scenario``: the validated scenario configuration (Task 1.1.5, #98)
- ``StreamFactory``: builds the random substreams from the master seed
  (Task 1.1.3, #9)
- ``ComponentFactory``: builds the network, trains and passengers
  (Task 1.1.4, #97, then US-1.2 and US-1.3)

A component follows the Architecture page: the event queue drives train logic
and passenger logic, which react to events by scheduling new ones. Every
component sees every event, in the fixed order of the component list, so the
dispatch order is deterministic. No control strategy is involved yet.

Output, written to ``output_dir``:

- ``events.jsonl``: processed events except skipped types, one JSON record per line
- ``summary.json``: counts for the run
- ``manifest.json``: scenario metadata and configured disruption status
- ``decisions.jsonl``: one audit record per hold decision (#44), from every
  component that keeps them, plus what the strategy saw next to the true
  values when the run has a prediction error model (#39); otherwise empty

The output files always come from the same run. A folder that already holds
any output file is rejected before the run starts, and a run that fails removes
everything it wrote, so a failed rerun never leaves old and new results mixed.
"""

import datetime
import logging
import math
import subprocess
from collections.abc import Callable, Iterator, Sequence, Set
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol, runtime_checkable

from simulator.control.decision_audit import (
    DECISIONS_FILE,
    DecisionAuditSource,
    EncodedAuditSource,
    EncodedDecisionRecord,
    write_decision_log,
)
from simulator.control.settings import ControlSettings
from simulator.control.validation import (
    PostRunValidationFailedError,
    validate_run_results,
)
from simulator.engine.event_log import (
    EVENTS_FILE,
    MANIFEST_FILE,
    SUMMARY_FILE,
    EventLogWriter,
    RunSummary,
    partial_path,
    write_manifest,
    write_summary,
)
from simulator.engine.event_queue import Scheduler
from simulator.engine.events import Event, EventType
from simulator.scenario_parameters import ScenarioParameters

log = logging.getLogger(__name__)


class Scenario(Protocol):
    """The parts of a scenario the runner reads."""

    @property
    def duration_s(self) -> float:
        """Length of the simulated period, in seconds."""
        ...

    @property
    def master_seed(self) -> int:
        """Seed that every random substream of the run is derived from."""
        ...


class Component(Protocol):
    """A part of the simulation that schedules and reacts to events."""

    def start(self, scheduler: Scheduler) -> None:
        """Schedule the component's first events, before the clock starts."""
        ...

    def handle(self, event: Event, scheduler: Scheduler) -> None:
        """React to a processed event, possibly by scheduling new events."""
        ...


@runtime_checkable
class ManifestContributor(Protocol):
    """A component that reports disruption metadata for the run manifest."""

    def manifest_entries(self) -> Sequence[dict[str, object]]:
        """Return JSON-compatible entries describing configured disruptions."""
        ...


@runtime_checkable
class BoardingManifestContributor(Protocol):
    """A component reporting configured boarding-throughput constraints."""

    def boarding_manifest_entries(self) -> Sequence[dict[str, object]]:
        """Return JSON-compatible per-train fixed-window settings."""
        ...


# The runner only passes the random streams on to the components, so their
# type is left to the stream factory (Task 1.1.3, #9)
StreamFactory = Callable[[int], object]
ComponentFactory = Callable[[Scenario, object], Sequence[Component]]


class RunError(RuntimeError):
    """A run could not be completed or its output could not be written."""


@dataclass(frozen=True)
class RunResult:
    """What a finished run produced."""

    summary: RunSummary
    events_path: Path
    summary_path: Path
    manifest_path: Path
    decisions_path: Path


def _check_scenario(scenario: Scenario) -> None:
    """Reject values the runner cannot work with before any file is created."""
    duration_s = scenario.duration_s
    if isinstance(duration_s, bool) or not isinstance(duration_s, int | float):
        raise ValueError("scenario.duration_s must be a number of seconds")
    if not math.isfinite(duration_s) or duration_s < 0:
        raise ValueError(
            f"scenario.duration_s must be finite and >= 0, got {duration_s}"
        )
    seed = scenario.master_seed
    # SeedSequence only accepts non-negative integers
    if isinstance(seed, bool) or not isinstance(seed, int) or seed < 0:
        raise ValueError(
            f"scenario.master_seed must be a non-negative integer, got {seed!r}"
        )


def _check_skipped_event_types(
    skip_event_types: Set[EventType] | None,
) -> frozenset[EventType]:
    """Validate and copy the log filter before components start."""
    if skip_event_types is None:
        return frozenset()
    if not isinstance(skip_event_types, Set) or any(
        not isinstance(event_type, EventType) for event_type in skip_event_types
    ):
        raise ValueError("skip_event_types must be a set of EventType values")
    return frozenset(skip_event_types)


def _check_output_dir(*output_paths: Path) -> None:
    """Reject a folder that already holds the output of another run."""
    existing = [path.name for path in output_paths if path.exists()]
    if existing:
        raise RunError(
            f"{output_paths[0].parent} already contains run output "
            f"({', '.join(existing)}); use an empty or new folder"
        )


def _discard_output(*output_paths: Path) -> None:
    """Remove every file a failed run wrote, finished or partial.

    Safe because ``_check_output_dir`` made sure none of them existed before
    the run. A file that cannot be removed is logged, not raised, so the
    error that failed the run is the one the caller sees.
    """
    for path in output_paths:
        for leftover in (path, partial_path(path)):
            try:
                leftover.unlink(missing_ok=True)
            except OSError as error:
                log.warning("could not remove %s: %s", leftover, error)


def _process_events(
    scheduler: Scheduler,
    components: Sequence[Component],
    summary: RunSummary,
    events_path: Path,
    end_s: float,
    skip_event_types: frozenset[EventType],
    on_event: Callable[[], None] | None,
) -> None:
    """Process all events up to ``end_s`` seconds, logging selected types."""
    with EventLogWriter(events_path) as event_log:

        def process(event: Event) -> None:
            if on_event is not None:
                on_event()
            # Log first, so the log shows the event before anything the
            # components schedule in response to it
            if event.event_type not in skip_event_types:
                event_log.write(event)
            summary.record(event)
            for component in components:
                component.handle(event, scheduler)

        scheduler.run_until(end_s, process)
    summary.events_pending = scheduler.pending


def _manifest_record(
    scenario: Scenario, components: Sequence[Component]
) -> dict[str, Any]:
    """Collect scenario, code, and disruption metadata for the run."""
    name = getattr(scenario, "name", "custom")
    description = getattr(scenario, "description", None)
    if not isinstance(name, str) or not name.strip():
        raise ValueError("scenario.name must be a non-empty string")
    if description is not None and (
        not isinstance(description, str) or not description.strip()
    ):
        raise ValueError("scenario.description must be a non-empty string")
    disruptions = [
        entry
        for component in components
        if isinstance(component, ManifestContributor)
        for entry in component.manifest_entries()
    ]
    manifest: dict[str, Any] = {
        "scenario_name": name,
        "scenario_description": description,
        "master_seed": scenario.master_seed,
        "duration_s": float(scenario.duration_s),
        "code_version": _get_code_version(),
        "gtfs_version": getattr(scenario, "gtfs_version", "unknown"),
        "timestamp": datetime.datetime.now(datetime.UTC).isoformat(),
        "disruptions": disruptions,
    }
    parameters = getattr(scenario, "parameters", None)
    if isinstance(parameters, ScenarioParameters):
        # Demand and service values of the run (#258), saved as plain JSON
        manifest["parameters"] = parameters.to_dict()
    elif parameters is not None:
        manifest["parameters"] = parameters
    # Records which strategy produced the results (#45); test stand-in
    # scenarios without control settings leave the key out
    control = getattr(scenario, "control", None)
    if isinstance(control, ControlSettings):
        manifest["control"] = control.to_dict()
        # Every kappa = 0: perfect information, reported as an unachievable
        # upper bound and never as a deployable result (section 7, #39)
        manifest["upper_bound"] = control.prediction_error.perfect_information
    boarding = [
        entry
        for component in components
        if isinstance(component, BoardingManifestContributor)
        for entry in component.boarding_manifest_entries()
    ]
    if boarding:
        manifest["rem_door_throughput"] = boarding
    return manifest


def _decision_records(
    components: Sequence[Component],
) -> Iterator[dict[str, Any] | EncodedDecisionRecord]:
    """Collect audit records in component order, so the file is reproducible.

    Components that already hold encoded lines hand them over unchanged, so
    the writer does not decode and re-encode a full day of estimates.
    """
    for component in components:
        if isinstance(component, EncodedAuditSource):
            yield from component.encoded_decision_records()
        elif isinstance(component, DecisionAuditSource):
            yield from component.decision_records()


def _get_code_version() -> str:
    """Return the current Git commit, or 'unknown' if unavailable."""
    try:
        result = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            check=True,
            capture_output=True,
            text=True,
        )
        return result.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return "unknown"


def run_scenario(
    scenario: Scenario,
    build_streams: StreamFactory,
    build_components: ComponentFactory,
    output_dir: Path,
    *,
    skip_event_types: Set[EventType] | None = None,
    on_event: Callable[[], None] | None = None,
) -> RunResult:
    """Run one scenario from time 0 to ``scenario.duration_s``.

    Args:
        scenario: validated scenario configuration.
        build_streams: builds the random substreams from the master seed.
        build_components: builds the components from the scenario and streams.
        output_dir: folder for the event log, summary and manifest. Created if
            missing. Must not already contain output from another run.
        skip_event_types: event types omitted from the log (US-1.3, #21).
            Defaults to logging everything. Use ``PASSENGER_EVENT_TYPES``
            from ``event_log`` to disable detailed passenger recording.
            All events still reach components and contribute to the summary.
        on_event: called with no arguments before each event is processed.
            The API passes its request time limit check here, so the
            simulator never reads the clock and seeded runs stay identical.
            Whatever it raises stops the run, like a component error.

    Raises:
        ValueError: scenario metadata, duration, master seed or log filter is invalid.
        RunError: the output folder already holds run output, or the output
            could not be written. Nothing from this run is left behind.
    """
    _check_scenario(scenario)
    skipped_types = _check_skipped_event_types(skip_event_types)
    events_path = output_dir / EVENTS_FILE
    summary_path = output_dir / SUMMARY_FILE
    manifest_path = output_dir / MANIFEST_FILE
    decisions_path = output_dir / DECISIONS_FILE
    output_paths = (events_path, summary_path, manifest_path, decisions_path)
    _check_output_dir(*output_paths)
    _manifest_record(scenario, ())
    streams = build_streams(scenario.master_seed)
    components = list(build_components(scenario, streams))
    scheduler = Scheduler()
    for component in components:
        component.start(scheduler)

    seed = scenario.master_seed
    summary = RunSummary(
        master_seed=seed,
        duration_s=float(scenario.duration_s),
        skipped_event_types=skipped_types,
    )
    log.info("starting run: seed=%d duration=%s s", seed, scenario.duration_s)
    try:
        output_dir.mkdir(parents=True, exist_ok=True)
        _process_events(
            scheduler,
            components,
            summary,
            events_path,
            scenario.duration_s,
            skipped_types,
            on_event,
        )
        write_summary(summary, summary_path)
        write_manifest(_manifest_record(scenario, components), manifest_path)
        write_decision_log(_decision_records(components), decisions_path)

        # Task 2.5.6 (#59): Verify constraints and passenger conservation after the run.
        try:
            validate_run_results(summary)
        except PostRunValidationFailedError as error:
            raise RunError(f"Post-run validation failed: {error}") from error

    except OSError as error:
        _discard_output(*output_paths)
        log.exception("could not write run output to %s: %s", output_dir, error)
        raise RunError(f"could not write run output to {output_dir}") from error
    except BaseException:
        # Any other failure (a component error, Ctrl+C) also removes the
        # partial output, then propagates unchanged
        _discard_output(*output_paths)
        raise

    log.info(
        "finished run: seed=%d events=%d pending=%d",
        scenario.master_seed,
        summary.events_processed,
        summary.events_pending,
    )
    return RunResult(
        summary=summary,
        events_path=events_path,
        summary_path=summary_path,
        manifest_path=manifest_path,
        decisions_path=decisions_path,
    )
