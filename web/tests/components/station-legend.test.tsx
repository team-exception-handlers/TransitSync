// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
/** The station map legend (#378) and schematic note (#368), in the station view. */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { StationLegend } from "../../src/components/station-legend";
import { stationViewData } from "../../src/data/station-view-data";
import { MARKER_COLORS } from "../../src/lib/station-markers";
import { usePlaybackStore } from "../../src/store/use-playback-store";
import { StationView } from "../../src/views/station-view";

beforeEach(() => {
  // jsdom has no canvas; the station view's map only needs the calls to exist.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(new Proxy({}, {
    get: () => vi.fn(),
  }) as unknown as CanvasRenderingContext2D);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** The legend row whose text is `label`, and its swatch's shapes. */
function swatch(label: string) {
  const row = screen.getByText(label).closest("li");
  if (!row) throw new Error(`No legend row for ${label}`);
  return row.querySelector("svg") as SVGSVGElement;
}

it("names every marker the map draws, passengers first, then trains", () => {
  render(<StationLegend />);
  const items = within(screen.getByRole("list", { name: "Map legend" })).getAllByRole("listitem");
  expect(items.map((item) => item.textContent)).toEqual([
    "Passenger walking",
    "Passenger waiting on the platform",
    "Passenger in the queue to board",
    "Passenger boarding",
    "Passenger who missed the connection",
    "Passenger you are following",
    "Train at the platform",
  ]);
});

it("draws each swatch in the colour the canvas uses for that marker", () => {
  render(<StationLegend />);
  expect(swatch("Passenger boarding").querySelector("path")?.getAttribute("fill"))
    .toBe(MARKER_COLORS.boarding);
  expect(swatch("Passenger who missed the connection").querySelector("g")?.getAttribute("stroke"))
    .toBe(MARKER_COLORS.missed);
  expect(swatch("Passenger you are following").querySelector("circle")?.getAttribute("stroke"))
    .toBe(MARKER_COLORS.followed);
  // Queued is outlined only, which is what tells it apart from waiting.
  const queued = swatch("Passenger in the queue to board").querySelector("rect");
  expect(queued?.getAttribute("fill")).toBe("none");
  expect(queued?.getAttribute("stroke")).toBe(MARKER_COLORS.ink);
});

it("hides the swatches from screen readers, since the text names each marker", () => {
  const { container } = render(<StationLegend />);
  const svgs = Array.from(container.querySelectorAll("svg"));
  expect(svgs).toHaveLength(7);
  expect(svgs.every((svg) => svg.getAttribute("aria-hidden") === "true")).toBe(true);
});

it("shows the legend and the schematic note under the map in the station view", () => {
  usePlaybackStore.getState().loadData(stationViewData);
  render(<StationView />);
  const region = screen.getByRole("region", { name: "Station view" });
  expect(within(region).getByRole("list", { name: "Map legend" })).toBeDefined();
  expect(within(region).getByText(/Schematic, not to scale/)).toBeDefined();
});
