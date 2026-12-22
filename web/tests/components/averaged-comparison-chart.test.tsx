// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
// Compare chart averaged over several runs, with confidence ranges (US-6.2, #276)
// and the buckets the run end cut short (#545)
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AveragedComparisonChart } from "../../src/components/averaged-comparison-chart";
import type { ConfidenceRange, PairedComparison, StrategyBucket } from "../../src/lib/paired-comparison";
import { SizedResizeObserver } from "../fixtures/sized-resize-observer";

const bucket = (start_s: number, mean_s: number, range_s: ConfidenceRange | null, runs_used = 4): StrategyBucket =>
  ({ start_s, runs_used, mean_s, range_s, capped: 0, left_out: 0, passengers: 20 });

// The same bucket with passengers the run end cut short; 1 of 20 is the 5% that stripes it
const cutShort = (base: StrategyBucket, capped: number, left_out: number, passengers = 20): StrategyBucket =>
  ({ ...base, capped, left_out, passengers });

// A bucket where nobody left in any run
const nobodyLeft = (start_s: number, left_out: number): StrategyBucket =>
  ({ start_s, runs_used: 0, mean_s: null, range_s: null, capped: 0, left_out, passengers: left_out });

// 4 runs at 90%, so a hard-coded 10 or 95% cannot pass. Both strategies average
// 220 s in the second bucket, with different ranges
const COMPARISON: PairedComparison = {
  holdingStrategy: "connection_protection", replications: 4, confidenceLevel: 0.9,
  holding: [bucket(0, 200, [190, 210]), bucket(300, 220, [205, 235]), bucket(600, 180, [170, 190])],
  noHolding: [bucket(0, 240, [225, 255]), bucket(300, 220, [212, 228]), bucket(600, 200, [190, 210])],
  difference: null,
};

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", SizedResizeObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderChart(changes: Partial<PairedComparison> = {}, duration_s = 900): HTMLElement {
  let container!: HTMLElement;
  act(() => {
    ({ container } = render(
      <AveragedComparisonChart comparison={{ ...COMPARISON, ...changes }} duration_s={duration_s} />,
    ));
  });
  return container;
}

// The [x, y] pixels of each drawn path, in drawing order
function pathPoints(container: HTMLElement, selector: string): number[][][] {
  return Array.from(container.querySelectorAll(selector)).map((path) =>
    Array.from((path.getAttribute("d") ?? "").matchAll(/(-?[\d.]+),(-?[\d.]+)/g))
      .map(([, x, y]) => [Number(x), Number(y)]));
}

// How many separate pieces each drawn path has; a gap starts a new one
function pathPieces(container: HTMLElement, selector: string): (number | undefined)[] {
  return Array.from(container.querySelectorAll(selector))
    .map((path) => path.getAttribute("d")?.match(/M/g)?.length);
}

// One attribute of every matching element, in drawing order
function attributes(container: HTMLElement, selector: string, name: string): (string | null)[] {
  return Array.from(container.querySelectorAll(selector)).map((element) => element.getAttribute(name));
}

// Hover the chart at pixel x. jsdom has no layout, so give every element the 800 x 280 box
async function hoverAt(container: HTMLElement, clientX: number): Promise<(string | null)[]> {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    { x: 0, y: 0, left: 0, top: 0, right: 800, bottom: 280, width: 800, height: 280, toJSON: () => ({}) },
  );
  await act(async () => {
    fireEvent.mouseMove(container.querySelector(".recharts-wrapper") as Element, { clientX, clientY: 140 });
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  return Array.from(screen.getByRole("status").children).map((line) => line.textContent);
}

describe("AveragedComparisonChart", () => {
  it("puts both strategies on one scale, so equal averages meet", () => {
    const container = renderChart();

    expect(container.querySelectorAll(".recharts-yAxis")).toHaveLength(1);
    const [noHolding, holding] = pathPoints(container, ".recharts-line-curve");
    expect(noHolding[1]).toStrictEqual(holding[1]);
    // Pixels grow downwards: no holding's 240 s is above holding's 200 s
    expect(noHolding[0][1]).toBeLessThan(holding[0][1]);
  });

  it("draws each band around its own strategy's line", () => {
    const container = renderChart();

    const bands = pathPoints(container, ".recharts-area-area");
    const lines = pathPoints(container, ".recharts-line-curve");
    // A band's path runs along the top, then back along the bottom, so points 0 and 5
    // are the first bucket's ends. Each range is centred on its mean
    for (const [side, line] of lines.entries()) {
      const [top, , , , , bottom] = bands[side];
      expect((top[1] + bottom[1]) / 2).toBeCloseTo(line[0][1], 6);
      expect(bottom[1]).toBeGreaterThan(top[1]);
    }
    // 30 s wide against 20 s wide: the bands are not swapped
    const heights = bands.map((band) => band[5][1] - band[0][1]);
    expect(heights[0] / heights[1]).toBeCloseTo(1.5, 6);
  });

  it("styles each strategy's band, bar, line and dot so both can be told apart", () => {
    // One bucket with a range, so each strategy has a band, a bar and a line
    const only = [bucket(300, 220, [205, 235])];
    const container = renderChart({ holding: only, noHolding: only });

    expect(attributes(container, ".recharts-line-curve", "stroke")).toStrictEqual(["#6b7280", "#1d4ed8"]);
    const bandColours = ["#6b7280", "#0066ff"];
    expect(attributes(container, ".recharts-area-area", "fill")).toStrictEqual(bandColours);
    expect(attributes(container, ".recharts-reference-line-line", "stroke")).toStrictEqual(bandColours);
    expect(attributes(container, ".recharts-line-curve", "stroke-dasharray")).toStrictEqual(["6 4", null]);
    // See-through, so neither band hides the other
    expect(attributes(container, ".recharts-area-area", "fill-opacity")).toStrictEqual(["0.28", "0.28"]);
    expect(attributes(container, ".recharts-reference-line-line", "stroke-opacity")).toStrictEqual(["0.28", "0.28"]);
    // A single bucket's line has no length, so only its dot shows the average
    expect(container.querySelectorAll(".recharts-line-dot")).toHaveLength(2);
  });

  it("zooms the axis to the data instead of starting at 0", () => {
    const container = renderChart();

    const ticks = Array.from(container.querySelectorAll(
      ".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value",
    )).map((tick) => Number.parseFloat(tick.textContent ?? ""));
    expect(ticks.length).toBeGreaterThan(1);
    expect(Math.min(...ticks)).toBeGreaterThan(0);
    // The whole band still fits: the lowest range end is 170 s and the highest 255 s
    expect(Math.min(...ticks)).toBeLessThanOrEqual(170);
    expect(Math.max(...ticks)).toBeGreaterThanOrEqual(255);
  });

  it("names both strategies and explains the shading in the legend", () => {
    renderChart();

    const items = within(screen.getByRole("list", { name: "Strategies" })).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toStrictEqual([
      "No holding", "Holding (Connection protection)", "Shaded: 90% confidence range, 4 runs",
    ]);
  });

  it("says how to read the chart", () => {
    renderChart();

    expect(screen.getByRole("heading", { name: "Time to depart: holding vs no holding" })).toBeDefined();
    const note = screen.getByText(/transferring passengers only/i).textContent;
    expect(note).toContain("4 runs with different random seeds");
    expect(note).toContain("may not start at 0");
    expect(note).toContain("Overlapping bands do not mean holding made no difference");
  });

  it("stripes only the buckets the run end cut short", () => {
    // Nobody in the first bucket, one left out in the second, one capped without
    // holding in the third
    const { holding, noHolding } = COMPARISON;
    const container = renderChart({
      holding: [holding[0], cutShort(holding[1], 0, 1), holding[2]],
      noHolding: [noHolding[0], cutShort(noHolding[1], 0, 1), cutShort(noHolding[2], 1, 0)],
    });

    const [line] = pathPoints(container, ".recharts-line-curve");
    const numbers = (name: string) => attributes(container, ".recharts-reference-area-rect", name).map(Number);
    // The second and third buckets: each starts at its point and is one bucket wide
    const [starts, widths] = [numbers("x"), numbers("width")];
    expect(starts).toHaveLength(2);
    for (const [index, start] of starts.entries()) {
      expect(start).toBeCloseTo(line[index + 1][0], 6);
      expect(widths[index]).toBeCloseTo(line[1][0] - line[0][0], 6);
    }
    // Striped, and not faded
    const areas = Array.from(container.querySelectorAll(".recharts-reference-area-rect"));
    for (const area of areas) {
      const id = /^url\(#(.+)\)$/.exec(area.getAttribute("fill") ?? "")?.[1];
      expect(container.querySelector(`pattern[id="${id}"] line`)).not.toBeNull();
      expect(area.getAttribute("fill-opacity")).toBe("1");
    }
    // Behind the bands and lines
    const [area] = areas;
    for (const shape of Array.from(container.querySelectorAll(".recharts-area-area, .recharts-line-curve"))) {
      expect(area.compareDocumentPosition(shape)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });

  it("explains the stripes in the legend and the note", () => {
    const container = renderChart({
      holding: [cutShort(COMPARISON.holding[0], 1, 0)], noHolding: [COMPARISON.noHolding[0]],
    });

    const items = within(screen.getByRole("list", { name: "Strategies" })).getAllByRole("listitem");
    expect(items.at(-1)?.textContent).toBe("Cut short by the run end");
    expect(screen.getByText(/^Where the chart is striped, at least 5% of the passengers had not left by the run end/)).toBeDefined();
    // The swatch matches the stripes' colour, width and gap
    const stripe = container.querySelector("pattern line");
    const pattern = stripe?.parentElement;
    const swatch = items.at(-1)?.querySelector<HTMLElement>(".comparison-legend-cut-short");
    const [colour, width, gap] = [stripe?.getAttribute("stroke"), stripe?.getAttribute("stroke-width"),
      pattern?.getAttribute("width")];
    // The browser turns hex into rgb()
    const probe = document.createElement("span");
    probe.style.color = colour ?? "";
    expect(probe.style.color).not.toBe("");
    const stripes = `${probe.style.color} ${width}px, transparent ${width}px, transparent ${gap}px`;
    expect(swatch?.style.background).toContain(stripes);
  });

  it("does not stripe a bucket with under 5% cut short, but counts them on hover", async () => {
    // 1 of 160 passengers is 0.6%
    const few = [cutShort(bucket(0, 200, [190, 210]), 0, 1, 160)];
    const container = renderChart({ holding: few, noHolding: few }, 300);

    expect(container.querySelectorAll(".recharts-reference-area-rect")).toHaveLength(0);
    expect(screen.queryByText("Cut short by the run end")).toBeNull();
    expect(screen.queryByText(/chart is striped/)).toBeNull();
    expect((await hoverAt(container, 70)).slice(3)).toStrictEqual([
      "Had not left by the run end, of 160 passengers over 4 runs:",
      "With either strategy: 1 not in the averages",
    ]);
  });

  it("neither draws nor explains stripes when everyone left", () => {
    const container = renderChart();

    expect(container.querySelectorAll(".recharts-reference-area-rect")).toHaveLength(0);
    expect(screen.queryByText(/chart is striped/)).toBeNull();
  });

  it("says when holding changed nothing, with the run count", () => {
    const container = renderChart({ holding: COMPARISON.noHolding });

    expect(screen.getByText("Holding did not change transfer times in any of these 4 runs.")).toBeDefined();
    expect(container.querySelectorAll(".recharts-line-curve")).toHaveLength(2);
  });

  it("does not say so when holding changed something", () => {
    renderChart();

    expect(screen.queryByText(/Holding did not change/)).toBeNull();
  });

  it("breaks the band but not the line at a bucket without a range", () => {
    const holding = [
      bucket(0, 200, [190, 210]), bucket(300, 210, [200, 220]), bucket(600, 215, null),
      bucket(900, 220, [210, 230]), bucket(1200, 225, [215, 235]),
    ];
    const container = renderChart({ holding, noHolding: holding }, 1500);

    expect(pathPieces(container, ".recharts-area-area")).toStrictEqual([2, 2]);
    expect(pathPieces(container, ".recharts-line-curve")).toStrictEqual([1, 1]);
    // Every range has a neighbour, so none needs a bar of its own
    expect(container.querySelectorAll(".recharts-reference-line-line")).toHaveLength(0);
  });

  it("leaves a gap in the lines where nobody arrived", () => {
    const buckets = [0, 300, 900, 1200].map((start_s) => bucket(start_s, 200, [190, 210]));
    const container = renderChart({ holding: buckets, noHolding: buckets }, 1500);

    expect(pathPieces(container, ".recharts-line-curve")).toStrictEqual([2, 2]);
  });

  it("draws a bar for a range with no neighbour, where a band has no width", () => {
    // Holding has a range only in the middle bucket; no holding has all three
    const container = renderChart({
      holding: [bucket(0, 200, null), bucket(300, 220, [205, 235]), bucket(600, 180, null)],
    });

    const bars = container.querySelectorAll(".recharts-reference-line-line");
    expect(bars).toHaveLength(1);
    const height = Math.abs(Number(bars[0].getAttribute("y1")) - Number(bars[0].getAttribute("y2")));
    expect(height).toBeGreaterThan(10);
    const [, holdingLine] = pathPoints(container, ".recharts-line-curve");
    expect(Number(bars[0].getAttribute("x1"))).toBeCloseTo(holdingLine[1][0], 6);
    // Like a band, the bar sits behind both lines
    for (const line of Array.from(container.querySelectorAll(".recharts-line-curve"))) {
      expect(bars[0].compareDocumentPosition(line)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });

  it("shows each average and its range on hover", async () => {
    const container = renderChart();

    // The plot starts near x = 62, so this is the first bucket
    expect(await hoverAt(container, 70)).toStrictEqual([
      "0m 0s – 5m 0s",
      "No holding: 240.0 s (225.0 to 255.0 s)",
      "Holding (Connection protection): 200.0 s (190.0 to 210.0 s)",
    ]);
  });

  it("says on hover when a bucket covers only some of the runs", async () => {
    const some = [bucket(0, 200, [150, 250], 3)];
    const container = renderChart({ holding: some, noHolding: some }, 300);

    expect((await hoverAt(container, 70))[0]).toBe("0m 0s – 5m 0s · 3 of 4 runs");
  });

  it("explains a missing range and an empty bucket on hover", async () => {
    // The last bucket has no passengers at all, the first too few runs for a range
    const only = [bucket(0, 200, null, 1)];
    const container = renderChart({ holding: only, noHolding: only }, 600);

    expect(await hoverAt(container, 70)).toContain("No holding: 200.0 s · too few runs for a range");
    expect(await hoverAt(container, 780)).toStrictEqual([
      "5m 0s – 10m 0s", "No holding: no passengers", "Holding (Connection protection): no passengers",
    ]);
  });

  it("counts on hover who had not left, for each strategy and for both", async () => {
    const container = renderChart({
      holding: [cutShort(bucket(0, 200, [190, 210]), 2, 548, 600)],
      noHolding: [cutShort(bucket(0, 240, [225, 255]), 27, 548, 600)],
    }, 300);

    expect(await hoverAt(container, 70)).toStrictEqual([
      "0m 0s – 5m 0s",
      "No holding: 240.0 s (225.0 to 255.0 s)",
      "Holding (Connection protection): 200.0 s (190.0 to 210.0 s)",
      "Had not left by the run end, of 600 passengers over 4 runs:",
      "No holding: 27 counted as leaving at the run end",
      "Holding (Connection protection): 2 counted as leaving at the run end",
      "With either strategy: 548 not in the averages",
    ]);
  });

  it("names only the counts above 0 on hover", async () => {
    const container = renderChart({
      holding: [bucket(0, 200, [190, 210])], noHolding: [cutShort(bucket(0, 240, [225, 255]), 1, 0)],
    }, 300);

    expect((await hoverAt(container, 70)).slice(3)).toStrictEqual([
      "Had not left by the run end, of 20 passengers over 4 runs:", "No holding: 1 counted as leaving at the run end",
    ]);
  });

  it("leaves a striped gap where nobody left, and says why on hover", async () => {
    const buckets = [bucket(0, 200, [190, 210]), nobodyLeft(300, 57)];
    const container = renderChart({ holding: buckets, noHolding: buckets }, 600);

    expect(container.querySelectorAll(".recharts-reference-area-rect")).toHaveLength(1);
    expect(container.querySelectorAll(".recharts-line-dot")).toHaveLength(2);
    expect(await hoverAt(container, 780)).toStrictEqual([
      "5m 0s – 10m 0s",
      "No holding: no average",
      "Holding (Connection protection): no average",
      "Had not left by the run end, of 57 passengers over 4 runs:",
      "With either strategy: 57 not in the averages",
    ]);
  });

  it("renders nothing when the run has no length", () => {
    expect(renderChart({}, 0).firstChild).toBeNull();
  });
});
