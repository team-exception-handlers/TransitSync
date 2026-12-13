// AI contribution: 50% or more AI-generated
/**
 * Results screen: passenger delay and completed-transfer distributions.
 * Distribution requests follow the displayed run ID, independently of playback.
 * The sensitivity chart follows the run's connection, because its sweep uses
 * that connection's default settings rather than this run's.
 */
import { useEffect } from "react";
import { ConnectionHistogram } from "../components/connection-histogram";
import { useConnectionDistributionStore } from "../store/use-connection-distribution-store";

import { DelayChart } from "../components/DelayChart";
import { ExportControl } from "../components/ExportControl";
import { SensitivityChart } from "../components/sensitivity-chart";
import { useSensitivityStore } from "../store/use-sensitivity-store";
import { usePlaybackStore } from "../store/usePlaybackStore";

/**
 * Show delay and connection-time charts for the displayed simulation run.
 * Explain loading failures and cancel distribution requests when leaving the view.
 */
export function ResultsView() {
  // Only simulator output carries a time series; the bundled mocks do not.
  const hasTimeSeries = usePlaybackStore((state) => Boolean(state.data?.time_series));
  const runId = usePlaybackStore((state) => state.data?.run_id);
  const distribution = useConnectionDistributionStore();
  // Only simulator runs have a run ID; the bundled mock has no sweep to show.
  const connectionId = usePlaybackStore((state) =>
    state.data?.run_id ? state.selectedConnectionId : null);
  const sensitivity = useSensitivityStore();

  useEffect(() => {
    if (!runId) return;
    const controller = new AbortController();
    void useConnectionDistributionStore.getState().load(runId, controller.signal);
    return () => controller.abort();
  }, [runId]);

  useEffect(() => {
    if (!connectionId) return;
    const controller = new AbortController();
    void useSensitivityStore.getState().load(connectionId, controller.signal);
    return () => controller.abort();
  }, [connectionId]);

  // Hide a previous run immediately, including before the loading effect runs.
  const currentDistribution = distribution.runId === runId ? distribution : null;
  const currentSensitivity = sensitivity.connectionId === connectionId ? sensitivity : null;
  return (
    <>
      <h1 className="view-title">Results</h1>
      {hasTimeSeries ? (
        <>
          <ExportControl />
          <DelayChart />
        </>
      ) : (
        <p className="panel view-message">
          Results appear here once a simulation run is loaded. Run a scenario
          from Scenario setup to see passenger delay over time.
        </p>
      )}
      {runId && (
        <>
          {currentDistribution?.data ? (
            <ConnectionHistogram data={currentDistribution.data} />
          ) : (
            <p className="panel view-message">
              {currentDistribution?.error ?? "Loading connection times…"}
            </p>
          )}
        </>
      )}
      {connectionId && (
        currentSensitivity?.data ? (
          <SensitivityChart data={currentSensitivity.data} />
        ) : (
          <p className="panel view-message">
            {currentSensitivity?.error ?? "Loading parameter sensitivity…"}
          </p>
        )
      )}
    </>
  );
}
