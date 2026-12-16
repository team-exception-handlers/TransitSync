// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
/** Check numeric chart geometry and visible edge-case explanations. */
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ConnectionHistogram } from "../../src/components/connection-histogram";
import type { ConnectionDistribution } from "../../src/store/use-connection-distribution-store";

afterEach(cleanup);

/** Two observations occupy the first interval; all other bins remain visible. */
function distribution(): ConnectionDistribution {
  return {
    bins: Array.from({ length: 20 }, (_, index) => ({
      lower_s: index * 30, upper_s: (index + 1) * 30,
      count: index === 0 ? 2 : 0,
    })),
    observed_count: 2, incomplete_count: 1, overflow_count: 0,
    median_s: 15, p95_s: 25,
  };
}

it("renders the full range with numeric axes and passenger counts", () => {
  const { container } = render(<ConnectionHistogram data={distribution()} />);
  const bars = container.querySelectorAll("rect");
  expect(bars).toHaveLength(20);
  expect(bars[0].getAttribute("x")).toBe("60");
  expect(bars[0].getAttribute("width")).toBe("27");
  expect(bars[0].getAttribute("height")).toBe("180");
  expect(bars[19].getAttribute("x")).toBe("573");
  expect(screen.getByText("Passengers")).toBeDefined();
  expect(screen.getByText("Connection time (minutes)")).toBeDefined();
});

it("positions fractional percentiles independently of their bins", () => {
  const data = { ...distribution(), median_s: 170.5, p95_s: 600 };
  const { container } = render(<ConnectionHistogram data={data} />);
  const median = container.querySelector('[data-percentile="Median (P50)"]');
  const p95 = container.querySelector('[data-percentile="P95"]');
  // Plot starts at 60 and spans 540 pixels over 600 seconds.
  expect(Number(median?.getAttribute("x1"))).toBeCloseTo(213.45, 8);
  expect(p95?.getAttribute("x1")).toBe("600");
  expect(screen.getByText("Median (P50): 2 min 51 s")).toBeDefined();
  expect(screen.getByText("P95: 10 min 0 s")).toBeDefined();
});

it("keeps coincident percentile labels on separate rows", () => {
  const data = { ...distribution(), median_s: 15, p95_s: 15 };
  render(<ConnectionHistogram data={data} />);
  expect(screen.getByText("Median (P50)").getAttribute("y")).toBe("32");
  expect(screen.getByText("P95").getAttribute("y")).toBe("47");
});

it("pins an overflowing percentile and preserves its actual value", () => {
  const data = { ...distribution(), p95_s: 621, overflow_count: 20 };
  const { container } = render(<ConnectionHistogram data={data} />);
  const marker = container.querySelector('[data-percentile="P95"]');

  expect(marker?.getAttribute("x1")).toBe("600");
  expect(screen.getByText("P95 > 10 min")).toBeDefined();
  expect(screen.getByText(
    "P95: 10 min 21 s (outside 0-10 min range)",
  )).toBeDefined();
  expect(screen.getByText("Over 10 min: 20 passengers")).toBeDefined();
});

it("shows an empty full-range chart with unavailable percentiles", () => {
  const data = distribution();
  data.bins = data.bins.map((bin) => ({ ...bin, count: 0 }));
  data.observed_count = 0;
  data.median_s = null;
  data.p95_s = null;
  const { container } = render(<ConnectionHistogram data={data} />);
  expect(container.querySelectorAll("rect")).toHaveLength(20);
  expect(container.querySelectorAll("[data-percentile]")).toHaveLength(0);
  expect(screen.getByText("No completed transfers.")).toBeDefined();
  expect(screen.getByText("Median (P50): —")).toBeDefined();
});

it("uses the API range for bars, ticks, and percentile positions", () => {
  const data = distribution();
  data.bins = Array.from({ length: 30 }, (_, index) => ({
    lower_s: index * 30,
    upper_s: (index + 1) * 30,
    count: index === 0 ? 2 : 0,
  }));
  data.median_s = 450;
  data.p95_s = 900;

  const { container } = render(<ConnectionHistogram data={data} />);
  const bars = container.querySelectorAll("rect");

  expect(bars).toHaveLength(30);
  expect(bars[0].getAttribute("width")).toBe("18");
  expect(bars[29].getAttribute("x")).toBe("582");
  expect(container.querySelector('[data-percentile="Median (P50)"]')
    ?.getAttribute("x1")).toBe("330");
  expect(container.querySelector('[data-percentile="P95"]')
    ?.getAttribute("x1")).toBe("600");
  expect(screen.getByText("15", { selector: "svg text" })).toBeDefined();
  expect(screen.getByText("Over 15 min: 0 passengers")).toBeDefined();
});

it("pins both percentiles when both exceed the displayed range", () => {
  const data = { ...distribution(), median_s: 610, p95_s: 621 };
  const { container } = render(<ConnectionHistogram data={data} />);

  expect(container.querySelector('[data-percentile="Median (P50)"]')
    ?.getAttribute("x1")).toBe("600");
  expect(container.querySelector('[data-percentile="P95"]')
    ?.getAttribute("x1")).toBe("600");
  expect(screen.getByText("Median (P50) > 10 min")).toBeDefined();
  expect(screen.getByText("P95 > 10 min")).toBeDefined();
});

it("overlays both distributions with one passenger-count scale", () => {
  const selected = distribution();
  const baseline = distribution();
  baseline.bins[0].count = 4;
  baseline.observed_count = 4;

  const { container } = render(
    <ConnectionHistogram data={selected} label="Connection protection"
      comparison={{ data: baseline, label: "No control" }} />,
  );
  const selectedBars = container.querySelectorAll('[data-series="selected"]');
  const baselineBars = container.querySelectorAll('[data-series="comparison"]');

  expect(selectedBars).toHaveLength(20);
  expect(baselineBars).toHaveLength(20);
  expect(selectedBars[0].getAttribute("height")).toBe("90");
  expect(baselineBars[0].getAttribute("height")).toBe("180");
  expect(Number(selectedBars[0].getAttribute("width"))).toBeCloseTo(16.2, 8);
  expect(baselineBars[0].getAttribute("width")).toBe("27");
  expect(screen.getByRole("list", { name: "Strategy legend" }).textContent)
    .toContain("Connection protection");
  expect(screen.getByRole("list", { name: "Strategy legend" }).textContent)
    .toContain("No control");
});

it("preserves the selected histogram when overlay boundaries differ", () => {
  const baseline = distribution();
  baseline.bins = baseline.bins.slice(1);

  const { container } = render(
    <ConnectionHistogram data={distribution()}
      comparison={{ data: baseline, label: "No control" }} />,
  );

  expect(screen.getByRole("alert").textContent).toContain("histogram bins differ");
  expect(container.querySelectorAll('[data-series="comparison"]')).toHaveLength(0);
  expect(container.querySelectorAll('[data-series="selected"]')).toHaveLength(20);
});

it("shows the comparison strategy's own median and P95", () => {
  const baseline = distribution();
  baseline.median_s = 120;
  baseline.p95_s = 621;
  baseline.observed_count = 3;
  baseline.overflow_count = 1;

  render(
    <ConnectionHistogram data={distribution()} label="Connection protection"
      comparison={{ data: baseline, label: "No control" }} />,
  );

  const summary = screen.getByText(/^No control: /, { selector: "p"});
  expect(summary.textContent).toContain("median 2 min 0 s");
  expect(summary.textContent).toContain("P95 10 min 21 s");
  expect(summary.textContent).toContain("1 over 10 min");
});

it("shows unavailable comparison percentiles for an empty sample", () => {
  const baseline = distribution();
  baseline.bins = baseline.bins.map((bin) => ({ ...bin, count: 0 }));
  baseline.observed_count = 0;
  baseline.median_s = null;
  baseline.p95_s = null;

  render(
    <ConnectionHistogram data={distribution()}
      comparison={{ data: baseline, label: "No control" }} />,
  );

  const summary = screen.getByText(/^No control: /, {selector: "p"});
  expect(summary.textContent).toContain("median -");
  expect(summary.textContent).toContain("P95 -");
});