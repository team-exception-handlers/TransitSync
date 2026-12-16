// AI contribution: 50% or more AI-generated
/**
 * Compare screen (US-4.1, #230): the selected connection run with and without
 * holding, side by side, from the same starting conditions.
 *
 * Both runs come from one `/simulation/comparison` request, so they share the
 * scenario's service date and master seed (common random numbers). Both
 * canvases read the time from `usePlaybackStore`, so the one playback bar
 * below them plays, pauses, rewinds and seeks both panels together. A
 * passenger clicked in either panel is followed in both (US-4.2). Under the
 * split summary, one chart plots both runs' transfer delay over time (US-6.2),
 * or, on request, the average over several runs (#276). The selector under the
 * heading chooses the holding strategy for the whole screen (#277), and the
 * difference between the two strategies leads each chart (#278).
 * The summary board above the panels leads with the headline (US-12.1).
 */
import { useEffect, useMemo, useRef, useState } from "react";

import { AveragedComparison } from "../components/averaged-comparison";
import { ComparisonChart } from "../components/comparison-chart";
import { RunDifference } from "../components/comparison-difference";
import { ComparisonPanelStats, ComparisonSplitSummary } from "../components/comparison-panel-stats";
import { HoldingStrategySelector } from "../components/holding-strategy-selector";
import { FollowedPassengerBar, PassengerJourney } from "../components/passenger-journey";
import { PassengerMetricsPanel } from "../components/passenger-metrics-panel";
import { PlaybackControls } from "../components/playback-controls";
import { PlaybackTimeline } from "../components/playback-timeline";
import { SpeedSelector } from "../components/speed-selector";
import { SummaryBoard } from "../components/summary-board";
import { StationCanvas, type PassengerSelection } from "../components/station-canvas";
import { comparedSettings, replacedStrategy } from "../lib/compared-strategy";
import { comparisonSeries } from "../lib/comparison-series";
import type { ComparedPair } from "../lib/comparison-stats";
import { DEFAULT_RUN_SETTINGS, strategyLabel } from "../lib/run-settings";
import type { ComparisonRunner } from "../lib/simulation-api";
import { useComparisonStore, type ComparisonStatus } from "../store/use-comparison-store";
import { usePlaybackStore } from "../store/use-playback-store";
import { useRunSettingsStore } from "../store/use-run-settings-store";
import type { StationViewData } from "../types/station-view";
import { ConnectionHistogram } from "../components/connection-histogram";
import { PassengerComparisonResults } from "../components/passenger-comparison-results";
import "./compare-view.css";

interface CompareViewProps {
  /** Runs both sides; null when no API is configured. */
  runner: ComparisonRunner | null;
}

// Status line under the heading. `strategy` is the one asked for, since the
// panels may still show the previous pair.
function statusText(status: ComparisonStatus, strategy: string): string {
  const texts: Record<ComparisonStatus, string> = {
    idle: "Choose a connection to compare",
    loading: `Running ${strategyLabel(strategy)} and No holding…`,
    ready: "Both runs loaded · one shared playback clock",
    error: "Comparison failed",
  };
  return texts[status];
}

/**
 * Load the pair for the selected connection and its settings, and restart
 * playback at 0 when a new pair arrives so both sides begin together.
 * Settings are the ones last run for this connection, else the API defaults
 * that the station view's first run uses. Never the panel draft: values the
 * user has not run yet would make Compare disagree with the station view. Only
 * the strategy can differ, as `comparedSettings` explains (#277).
 *
 * Returns the strategy asked for, the last run's one if it had to be replaced,
 * and a function that asks again.
 */
function useComparisonLoader(runner: ComparisonRunner | null) {
  const connectionId = usePlaybackStore((state) => state.selectedConnectionId);
  const lastRun = useRunSettingsStore((state) =>
    (connectionId === null ? undefined : state.applied[connectionId]) ?? DEFAULT_RUN_SETTINGS);
  const picked = useRunSettingsStore((state) => state.pickedStrategy);
  // Memoised, because a new object on every render would restart the request
  const settings = useMemo(() => comparedSettings(lastRun, picked), [lastRun, picked]);
  // Counts retries; a change is what makes the effect below run again
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (runner === null || connectionId === null) return;
    const controller = new AbortController();
    void useComparisonStore.getState()
      .loadComparison(connectionId, settings, runner, controller.signal)
      .then((loaded) => {
        if (loaded) usePlaybackStore.getState().seek(0);
      });
    return () => controller.abort();
  }, [runner, connectionId, settings, attempt]);
  return {
    strategy: settings.strategy,
    replaced: replacedStrategy(lastRun, picked),
    retry: () => setAttempt((count) => count + 1),
  };
}

interface ComparisonPanelProps {
  title: string;
  run: StationViewData;
  pair?: ComparedPair;
  side: "holding" | "noHolding";
  /** The pick both panels share, so one click rings the passenger in both. */
  selection: PassengerSelection;
}

/** One labelled side: its canvas, connection outcomes, holding stats and followed passenger. */
function ComparisonPanel({ title, run, pair, side, selection }: Readonly<ComparisonPanelProps>) {
  return (
    <section className="panel comparison-panel" aria-label={title}>
      <h2 className="comparison-panel-title">{title}</h2>
      <StationCanvas data={run} selection={selection} label={title} />
      <PassengerMetricsPanel run={run} embedded />
      <ComparisonPanelStats run={run} pair={pair} side={side} />
      <PassengerJourney run={run} />
    </section>
  );
}

/** The heading, both panels and the shared playback bar. */
export function CompareView({ runner }: Readonly<CompareViewProps>) {
  const { strategy, replaced, retry } = useComparisonLoader(runner);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // A retry clears the error and its button with it. Focus moves to the heading
  // first, so it is never lost: a screen reader keeps its place on the page
  const tryAgain = () => {
    headingRef.current?.focus();
    retry();
  };
  // Whole-store subscription: every field here is shown, and it only changes
  // on a load, not on each clock tick.
  const comparison = useComparisonStore();
  const selection: PassengerSelection = {
    passengerId: comparison.selectedPassengerId, select: comparison.selectPassenger,
  };
  // Heading names the connection the shared selector picked.
  const selectedConnectionId = usePlaybackStore((state) => state.selectedConnectionId);
  const connectionLabel = usePlaybackStore((state) =>
    state.data?.connections.find((item) => item.id === selectedConnectionId)?.label);
  // Chart points only change when a new pair loads, so they are not rebuilt per render
  const { holding, noHolding, startingConditions, holdingStrategy } = comparison;
  const chartPoints = useMemo(() => comparisonSeries(
    holding?.passenger_outcomes ?? [], noHolding?.passenger_outcomes ?? [],
    startingConditions?.duration_s ?? 0,
  ), [holding, noHolding, startingConditions]);

  if (runner === null) {
    return (
      <>
        <h1 className="view-title">Compare</h1>
        <p className="panel view-message">
          Comparing runs needs the simulation API. Set VITE_API_URL and restart
          the app to run holding and no-holding side by side.
        </p>
      </>
    );
  }

  // The stored pair is shown only while it belongs to the selected connection.
  // A failed reload for new settings keeps the old pair, so the alert shows
  // above runs that are still valid to compare; after a connection switch the
  // old pair would sit under the new heading, so it is hidden until the new
  // pair loads. No holding comes first, matching "before → after".
  const pairIsForSelection = comparison.connectionId === selectedConnectionId;
  // The threshold comes from the API's split, so both sides use one value
  const threshold_s = comparison.passengerSplit?.unaffected_threshold_s;
  const pair: ComparedPair | undefined = holding && noHolding && threshold_s !== undefined
    ? { holding, noHolding, threshold_s } : undefined;
  return (
    <>
      <div className="comparison-heading">
        <h1 ref={headingRef} tabIndex={-1} className="view-title">Compare · {connectionLabel ?? "No connection"}</h1>
        {pairIsForSelection && startingConditions && (
          <p className="comparison-conditions">
            Same starting conditions: {startingConditions.serviceDate} · seed{" "}
            {startingConditions.masterSeed}
          </p>
        )}
        {/* <output> is natively a live status region, so no ARIA role is needed. */}
        <output className="station-status">{statusText(comparison.status, strategy)}</output>
        {comparison.error && (
          <>
            <p className="comparison-error" role="alert">{comparison.error}</p>
            {/* Clicking the checked card again does nothing, so a failure needs its own way back */}
            <button type="button" className="playback-button comparison-retry" onClick={tryAgain}>
              Try again
            </button>
          </>
        )}
      </div>
      <HoldingStrategySelector selected={strategy} replaced={replaced} />

      {pairIsForSelection && comparison.summary && holding && holdingStrategy && startingConditions && (
        <SummaryBoard summary={comparison.summary} holding={holding}
          holdingStrategy={holdingStrategy} conditions={startingConditions} />
      )}
      {pairIsForSelection && holding && noHolding && holdingStrategy && (
        <div className="comparison-panels">
          <ComparisonPanel
            title="No holding" run={noHolding} pair={pair} side="noHolding" selection={selection} />
          <ComparisonPanel
            title={`With holding · ${strategyLabel(holdingStrategy)}`} run={holding}
            pair={pair} side="holding" selection={selection} />
        </div>
      )}
      {pairIsForSelection && holding && noHolding && <FollowedPassengerBar />}
      {pairIsForSelection && pair && <ComparisonSplitSummary pair={pair} />}
      {pairIsForSelection && holding && noHolding && comparison.passengerSplit && (
        <PassengerComparisonResults split={comparison.passengerSplit} />
      )}
      {pairIsForSelection && holding && noHolding && holdingStrategy && (
        <AveragedComparison>
          <RunDifference holdingStrategy={holdingStrategy} holding={holding.passenger_outcomes ?? []}
            noHolding={noHolding.passenger_outcomes ?? []} duration_s={startingConditions?.duration_s ?? 0} />
          <ComparisonChart points={chartPoints} holdingStrategy={holdingStrategy}
            neverHeld={comparison.summary?.holds.count === 0} />
        </AveragedComparison>
      )}
      {pairIsForSelection && comparison.distributions && holdingStrategy && (
        <ConnectionHistogram
          data={comparison.distributions.holding}
          label={strategyLabel(holdingStrategy)}
          comparison={{
            data: comparison.distributions.noHolding,
            label: "No control",
          }}
        />
      )}

      {/* The same controls as the station view: they drive the one shared
          clock, so a single bar moves both panels. */}
      <section className="panel playback-region" aria-label="Shared playback">
        <PlaybackControls />
        <PlaybackTimeline />
        <SpeedSelector />
      </section>
    </>
  );
}
