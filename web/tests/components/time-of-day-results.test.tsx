// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
/** Exercise the Results route with a shared API response and multi-hour data. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stationViewData } from "../../src/data/station-view-data";
import { parseTimeOfDayResults } from "../../src/lib/time-of-day-results";
import { useConnectionDistributionStore } from "../../src/store/use-connection-distribution-store";
import { usePlaybackStore } from "../../src/store/use-playback-store";
import { ResultsView } from "../../src/views/results-view";
import { timeOfDayPayload } from "../fixtures/time-of-day";

vi.mock("../../src/lib/simulation-api", () => ({ configuredApiUrl: () => "https://api.example.test" }));

const RUN_ID = "a".repeat(64);
const CHART = "Results by time of day";
const BAND_PICKER = "Time band";
const SUCCESSFUL = "Successful connections";

/** Wait for the chart after the shared HTTP request completes. */
async function openResults(overrides: Partial<ReturnType<typeof timeOfDayPayload>> = {}) {
  const fetchMock = vi.fn().mockResolvedValue(Response.json({
    run_id: RUN_ID,
    ...timeOfDayPayload(),
    ...overrides,
    connection_time_distribution: {
      bins: [{ lower_s: 0, upper_s: 600, count: 1 }],
      observed_count: 1, incomplete_count: 0, overflow_count: 0, median_s: 60, p95_s: 60,
    },
  }));
  vi.stubGlobal("fetch", fetchMock);
  render(<ResultsView />);
  return { chart: await screen.findByRole("region", { name: CHART }), fetchMock };
}

/** Read the visible labels and value within the requested row. */
function period(chart: HTMLElement, label: string) {
  const bars = within(chart).getByRole("list");
  const row = within(bars).getByText(label, { exact: true }).closest("li");
  if (!row) throw new Error(`Missing chart row for ${label}`);
  return row;
}

beforeEach(() => {
  usePlaybackStore.setState({ data: { ...stationViewData, run_id: RUN_ID } });
  useConnectionDistributionStore.setState({
    runId: null, data: null, error: null, timeOfDay: null, timeOfDayError: null,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("displays all six periods and their observed windows from the same request as the histogram", async () => {
  const { chart, fetchMock } = await openResults();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("region", { name: "Connection time distribution" })).toBeDefined();
  expect(within(chart).getByRole("list", { name: SUCCESSFUL }).children).toHaveLength(6);
  expect(within(chart).getByText("Run window 08:30–16:30")).toBeDefined();
  const morning = period(chart, "Morning");
  expect(within(morning).getByText("08:30–09:00")).toBeDefined();
  expect(within(morning).getByText("4")).toBeDefined();
  // Four successful connections make a bar half as wide as Midday's eight.
  expect(morning.querySelector<HTMLElement>(".time-of-day-track > span")?.style.width).toBe("50%");
  const afternoon = within(period(chart, "Afternoon"));
  expect(afternoon.getByText("15:00–16:30")).toBeDefined();
  expect(afternoon.getByText("0")).toBeDefined();
  expect(period(chart, "Late night").textContent).toContain("Outside run");
});

it("changes the statistic and distinguishes a real zero from a missing average", async () => {
  const { chart } = await openResults();
  const picker = within(chart).getByRole("combobox", { name: "Statistic" });
  fireEvent.change(picker, { target: { value: "average_passenger_delay_s" } });
  expect(within(period(chart, "Morning")).getByText("0 s")).toBeDefined();
  expect(within(period(chart, "Midday")).getByText("45 s")).toBeDefined();
  expect(within(period(chart, "Afternoon")).getByText("—")).toBeDefined();
});

it("shows one period's statistics and returns to the full results without fetching again", async () => {
  const { chart, fetchMock } = await openResults();
  const picker = within(chart).getByRole("combobox", { name: BAND_PICKER });
  const list = within(chart).getByRole("list", { name: SUCCESSFUL });
  fireEvent.change(picker, { target: { value: "midday" } });

  expect(list.children).toHaveLength(1);
  expect(within(period(chart, "Midday")).getByText("8")).toBeDefined();
  expect(within(list).queryByText("Morning")).toBeNull();
  const details = within(chart).getByRole("region", { name: "Midday statistics" });
  expect(within(details).getByText("11")).toBeDefined();
  expect(within(details).getByText("45 s")).toBeDefined();
  expect(screen.getByRole("region", { name: "Connection time distribution" })).toBeDefined();

  fireEvent.change(picker, { target: { value: "" } });
  expect(list.children).toHaveLength(6);
  expect(within(chart).queryByRole("region", { name: "Midday statistics" })).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("allows a simulated period with no passengers and disables periods outside the run", async () => {
  const { chart } = await openResults();
  const picker = within(chart).getByRole("combobox", { name: BAND_PICKER });
  const options = within(picker).getAllByRole<HTMLOptionElement>("option");
  expect(options.filter((option) => option.disabled).map((option) => option.value))
    .toEqual(["early", "evening", "late"]);

  fireEvent.change(picker, { target: { value: "pm" } });
  const details = within(chart).getByRole("region", { name: "Afternoon statistics" });
  expect(within(details).getAllByText("0")).toHaveLength(3);
  expect(within(details).getAllByText("—")).toHaveLength(2);
});

it("starts with all periods when a different run loads", async () => {
  const { chart, fetchMock } = await openResults();
  fireEvent.change(within(chart).getByRole("combobox", { name: BAND_PICKER }), {
    target: { value: "midday" },
  });
  const nextRunId = "b".repeat(64);
  fetchMock.mockResolvedValueOnce(Response.json({ run_id: nextRunId, ...timeOfDayPayload() }));
  act(() => usePlaybackStore.setState({ data: { ...stationViewData, run_id: nextRunId } }));

  const next = await screen.findByRole("combobox", { name: BAND_PICKER }) as HTMLSelectElement;
  expect(next.value).toBe("");
  expect(screen.getByRole("list", { name: SUCCESSFUL }).children).toHaveLength(6);
});

it("keeps the late period connected across midnight", async () => {
  const { chart } = await openResults({ start_clock_s: 20 * 3600, duration_s: 6 * 3600 });
  expect(within(chart).getByText("Run window 20:00–02:00 (+1d)")).toBeDefined();
  expect(period(chart, "Late night").textContent).toContain("21:00–02:00 (+1d)");
});

it("rejects a break in the API's consecutive time bands", () => {
  const body = { run_id: RUN_ID, ...timeOfDayPayload() };
  body.time_of_day_metrics[1].start_clock_s += 1;
  expect(() => parseTimeOfDayResults(body, RUN_ID)).toThrow("Invalid time band order or start");
});
