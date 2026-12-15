// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
/** The tornado chart's rows, exact values, badges and the undefined-rate note (Task 9.1.1). */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { SensitivityChart } from "../../src/components/sensitivity-chart";
import { parseSensitivityAnalysis } from "../../src/lib/sensitivity";
import { SizedResizeObserver } from "../fixtures/sized-resize-observer";
import { point, sensitivityResponse } from "../fixtures/sensitivity-response";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", SizedResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderChart(body = sensitivityResponse()) {
  let container!: HTMLElement;
  act(() => {
    ({ container } = render(
      <SensitivityChart data={parseSensitivityAnalysis(body, "mcgill")} />,
    ));
  });
  return container;
}

it("draws one row per parameter with the biggest effect on top", () => {
  const container = renderChart();
  const labels = Array.from(container.querySelectorAll(
    ".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value",
  )).map((tick) => tick.textContent);
  expect(labels).toEqual(["Mean walking time", "Transfer volume"]);
  // Two bars (low and high) for each of the two parameters.
  expect(container.querySelectorAll(".recharts-bar-rectangle")).toHaveLength(4);
});

it("lists exact rates and each parameter's confidence badge", () => {
  renderChart();
  const walking = screen.getByTestId("sensitivity-walking_mean_s");
  expect(within(walking).getByText("110: 90.0%")).toBeDefined();
  expect(within(walking).getByText("130: 60.0%")).toBeDefined();
  expect(within(walking).getByText("Assumed")).toBeDefined();
  const volume = screen.getByTestId("sensitivity-transfer_volume");
  expect(within(volume).getByText("Estimated")).toBeDefined();
  expect(within(volume).getByRole("link").getAttribute("href")).toBe("https://example.org/rem");
});

it("explains a parameter left out because a run had no affected passengers", () => {
  const body = sensitivityResponse();
  body.parameters[1].high = point(80, null);
  body.parameters[1].effect = null as unknown as number;
  const container = renderChart(body);
  expect(container.querySelectorAll(".recharts-bar-rectangle")).toHaveLength(2);
  expect(screen.getByText(/Not in the chart: Transfer volume/)).toBeDefined();
  expect(screen.getByText("80: no affected passengers")).toBeDefined();
});
