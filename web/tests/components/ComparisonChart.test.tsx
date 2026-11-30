// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
/**
 * Tests for the holding versus no-holding delay chart (US-6.2, #275): both
 * series reach the chart, the legend names each strategy, both lines share
 * one pair of axes, empty buckets stay gaps and the hover box shows both values.
 */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ComparisonChart, ComparisonTooltip } from "../../src/components/ComparisonChart";
import { comparisonChartSeries } from "../../src/components/comparisonChartSeries";
import { comparisonSeries, type ComparisonPoint } from "../../src/lib/comparisonSeries";
import { SizedResizeObserver } from "../fixtures/sizedResizeObserver";

// Three buckets of a 900 s run; the holding side has nobody in the middle one
const POINTS: ComparisonPoint[] = [
  { time_s: 0, end_s: 300, holding_delay_s: 30, holding_count: 2, no_holding_delay_s: 90, no_holding_count: 1 },
  { time_s: 300, end_s: 600, holding_delay_s: null, holding_count: 0, no_holding_delay_s: 60, no_holding_count: 3 },
  { time_s: 600, end_s: 900, holding_delay_s: 15, holding_count: 1, no_holding_delay_s: 45, no_holding_count: 2 },
];

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", SizedResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Text of one axis's tick labels, left to right or bottom to top
function tickLabels(container: HTMLElement, axis: "xAxis" | "yAxis"): (string | null)[] {
  return Array.from(container.querySelectorAll(
    `.recharts-${axis}-tick-labels .recharts-cartesian-axis-tick-value`,
  )).map((tick) => tick.textContent);
}

// Render the chart inside act() so Recharts' size update lands before the checks
function renderChart(points: readonly ComparisonPoint[] = POINTS): HTMLElement {
  let container!: HTMLElement;
  act(() => {
    ({ container } = render(
      <ComparisonChart points={points} holdingStrategy="connection_protection" />,
    ));
  });
  return container;
}

describe("ComparisonChart", () => {
  it("names both strategies in the legend, no holding first as in the panels", () => {
    renderChart();

    const legend = screen.getByRole("list", { name: "Strategies" });
    const items = within(legend).getAllByRole("listitem").map((item) => item.textContent);
    expect(items).toStrictEqual(["No holding", "Holding (Connection protection)"]);
  });

  it("draws no holding dashed and holding solid so they differ without colour", () => {
    renderChart();

    const swatches = screen.getByRole("list", { name: "Strategies" }).querySelectorAll("[data-line-style]");
    expect(Array.from(swatches).map((swatch) => swatch.getAttribute("data-line-style")))
      .toStrictEqual(["dashed", "solid"]);
  });

  it("draws one line per strategy on a single shared pair of axes", () => {
    const container = renderChart();

    expect(container.querySelectorAll(".recharts-line")).toHaveLength(2);
    expect(container.querySelectorAll(".recharts-xAxis")).toHaveLength(1);
    expect(container.querySelectorAll(".recharts-yAxis")).toHaveLength(1);
  });

  it("leaves a gap where a strategy has nobody instead of plotting zero", () => {
    const container = renderChart();

    // Each line's dots are one group, in drawing order. No holding has a value
    // in all 3 buckets; holding only in 2, so it gets 2 dots and a gap
    const dotGroups = Array.from(container.querySelectorAll(".recharts-line-dots"));
    expect(dotGroups.map((group) => group.querySelectorAll(".recharts-line-dot").length))
      .toStrictEqual([3, 2]);
  });

  it("breaks the holding line at the empty bucket instead of joining across it", () => {
    const container = renderChart();

    // Each "M" starts a new piece of line: no holding is one piece, holding two
    const pieces = Array.from(container.querySelectorAll(".recharts-line-curve"))
      .map((curve) => curve.getAttribute("d")?.match(/M/g)?.length);
    expect(pieces).toStrictEqual([1, 2]);
  });

  it("draws the no-holding line itself dashed and the holding line solid", () => {
    const container = renderChart();

    const dashes = Array.from(container.querySelectorAll(".recharts-line-curve"))
      .map((curve) => curve.getAttribute("stroke-dasharray"));
    expect(dashes).toStrictEqual(["6 4", null]);
  });

  it("spans the whole run in minutes on the time axis and uses seconds for delay", () => {
    const container = renderChart();

    // The run is 900 s, so the axis must reach 15m even though the last bucket starts at 10m
    expect(tickLabels(container, "xAxis")).toStrictEqual(["0m", "5m", "10m", "15m"]);
    const delayLabels = tickLabels(container, "yAxis");
    expect(delayLabels.length).toBeGreaterThan(0);
    expect(delayLabels.every((label) => label?.endsWith("s"))).toBe(true);
  });

  it("puts every time label on a whole minute on a long run, with at most 6 gaps", () => {
    // 6000 s = 20 buckets. 20 / 6 = 3.33, rounded up to 4 buckets (20 min) per label;
    // 3 buckets would need 7 gaps. Nobody alighted, so only the axis is checked
    const container = renderChart(comparisonSeries([], [], 6000));

    expect(tickLabels(container, "xAxis")).toStrictEqual(["0m", "20m", "40m", "60m", "80m", "100m"]);
  });

  it("says the chart covers transferring passengers only", () => {
    renderChart();

    expect(screen.getByRole("heading", { name: "Transfer delay: holding vs no holding" })).toBeDefined();
    expect(screen.getByText(/transferring passengers only/i)).toBeDefined();
  });

  it("renders nothing when there are no buckets", () => {
    const container = renderChart([]);

    expect(container.firstChild).toBeNull();
  });
});

describe("ComparisonTooltip", () => {
  const SERIES = comparisonChartSeries("connection_protection");
  // Recharts passes the hovered point inside each series' payload entry
  const payloadFor = (point: ComparisonPoint) => [{ payload: point }, { payload: point }];

  it("shows the bucket's time range and both averages with passenger counts", () => {
    render(<ComparisonTooltip active payload={payloadFor(POINTS[0])} series={SERIES} />);

    // The time range first, then no holding before holding, as in the legend
    const lines = Array.from(screen.getByRole("status").children).map((line) => line.textContent);
    expect(lines).toStrictEqual([
      "0m 0s – 5m 0s",
      "No holding: 90.0 s · 1 passenger",
      "Holding (Connection protection): 30.0 s · 2 passengers",
    ]);
  });

  it("says when a strategy has nobody in the bucket", () => {
    render(<ComparisonTooltip active payload={payloadFor(POINTS[1])} series={SERIES} />);

    expect(screen.getByRole("status").textContent).toContain("Holding (Connection protection): no passengers");
  });

  it("shows nothing when the pointer is not over the chart", () => {
    const { container } = render(
      <ComparisonTooltip active={false} payload={payloadFor(POINTS[0])} series={SERIES} />,
    );

    expect(container.firstChild).toBeNull();
  });
});
