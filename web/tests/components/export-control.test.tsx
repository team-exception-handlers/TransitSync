// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ExportControl } from "../../src/components/export-control";
import { usePlaybackStore } from "../../src/store/use-playback-store";
import type { StationViewData } from "../../src/types/station-view";

const DELAY_ROWS = [
  { time_s: 0, average_passenger_delay_s: 1.5, passenger_count: 4 },
  { time_s: 300, average_passenger_delay_s: 2.5, passenger_count: 6 },
];

/** Stub the download; returns the createObjectURL spy and the file names saved. */
function stubDownload() {
  const createObjectURL = vi.fn<(blob: Blob) => string>(() => "blob:mock-url");
  vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
  const names: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    names.push(this.download);
  });
  return { createObjectURL, names };
}

/** A fake chart container using the same opt-in convention as a real chart.
 * Each SVG carries its own name, so a test can tell which one was exported. */
function FakeChart({ name, rows }: Readonly<{ name: string; rows?: readonly Record<string, unknown>[] }>) {
  return (
    <section
      aria-label={name}
      data-export-chart
      data-export-rows={rows ? JSON.stringify(rows) : undefined}
    >
      <svg width="10" height="10"><title>{name}</title></svg>
    </section>
  );
}

/** A chart like DelayChart: an HTML heading and subtitle, and a Recharts-style
 * HTML legend, all outside the <svg>. */
function LabelledChart() {
  return (
    <section aria-label="Passenger delay over time" data-export-chart>
      <div>
        <h2>Passenger delay over time</h2>
        <span>Average waiting delay per passenger</span>
      </div>
      <svg width="10" height="10" />
      <ul className="recharts-default-legend">
        <li className="recharts-legend-item">
          <span className="recharts-legend-item-text" style={{ color: "rgb(255, 0, 0)" }}>Average delay</span>
        </li>
      </ul>
    </section>
  );
}

/** Stub canvas 2D context and toBlob so PNG export runs without a real renderer.
 * Keeps each SVG data URL drawn, so a test can tell which chart went into the PNG,
 * plus the canvases, the colour of each filled rectangle and every text drawn. */
function stubCanvasRasterization() {
  const imageSources: string[] = [];
  const canvases: HTMLCanvasElement[] = [];
  const fillColors: string[] = [];
  const context = {
    fillStyle: "",
    font: "",
    scale: vi.fn(),
    fillRect: vi.fn(() => { fillColors.push(context.fillStyle); }),
    fillText: vi.fn(),
    drawImage: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    canvases.push(this);
    return context as unknown as CanvasRenderingContext2D;
  });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => {
    callback(new Blob(["png-bytes"], { type: "image/png" }));
  });
  vi.spyOn(globalThis.Image.prototype, "src", "set").mockImplementation(function stubSrc(value: string) {
    imageSources.push(value);
    // Fire onload asynchronously, like a real image decode would.
    queueMicrotask(() => this.onload?.(new Event("load")));
  });
  return { context, canvases, fillColors, imageSources };
}

describe("Results view export control (#304, #305)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    usePlaybackStore.setState(usePlaybackStore.getInitialState());
  });

  it("renders nothing when no chart is on the page", () => {
    render(<ExportControl />);

    expect(screen.queryByLabelText("Export chart")).toBeNull();
  });

  it("lists a chart found by its container's name, without any chart-specific code", () => {
    render(
      <>
        <FakeChart name="Passenger delay over time" />
        <ExportControl />
      </>,
    );

    expect(screen.getByRole("option", { name: "Passenger delay over time" })).toBeDefined();
  });

  it("lists every chart container present, by name, not just one", () => {
    render(
      <>
        <FakeChart name="Passenger delay over time" />
        <FakeChart name="Replication comparison" />
        <ExportControl />
      </>,
    );

    expect(screen.getByRole("option", { name: "Passenger delay over time" })).toBeDefined();
    expect(screen.getByRole("option", { name: "Replication comparison" })).toBeDefined();
  });

  it("exports the selected chart as a PNG by default", async () => {
    const { context } = stubCanvasRasterization();
    const objectUrl = "blob:mock-url";
    const createObjectURL = vi.fn((blob: Blob) => { expect(blob).toBeInstanceOf(Blob); return objectUrl; });
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
    const names: string[] = [];
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });

    render(
      <>
        <FakeChart name="Passenger delay over time" />
        <ExportControl />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Export" }));

    await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    const [blob] = createObjectURL.mock.calls[0];
    expect(blob.type).toBe("image/png");
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(names).toStrictEqual(["passenger-delay-over-time-export.png"]);
    expect(revokeObjectURL).toHaveBeenCalledWith(objectUrl);
    // Header 12 + 20 + 12 = 44 px (title only), then the 10 px chart, no legend
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 10, 54);
    expect(context.drawImage).toHaveBeenCalledWith(expect.any(Image), 0, 44, 10, 10);
    await vi.waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe('Export started for "Passenger delay over time"'));
  });

  it("draws the HTML title, subtitle and legend into a PNG sized for the pixel ratio", async () => {
    const { context, canvases, fillColors } = stubCanvasRasterization();
    vi.stubGlobal("URL", { ...URL, createObjectURL: vi.fn(() => "blob:mock-url"), revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.stubGlobal("devicePixelRatio", 2);

    render(
      <>
        <LabelledChart />
        <ExportControl />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Export" }));

    await vi.waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe('Export started for "Passenger delay over time"'));
    // Header 12 + 20 + 20 + 12 = 64, chart 10, legend 20 + 12 = 32: 106 x 10 CSS px, doubled
    expect([canvases[0].width, canvases[0].height]).toStrictEqual([20, 212]);
    expect(context.scale).toHaveBeenCalledWith(2, 2);
    expect(context.drawImage).toHaveBeenCalledWith(expect.any(Image), 0, 64, 10, 10);
    expect(context.fillText.mock.calls).toStrictEqual([
      ["Passenger delay over time", 12, 26],
      ["Average waiting delay per passenger", 12, 46],
      ["Average delay", 28, 94],
    ]);
    // White background, then the legend marker in the legend item's colour
    expect(context.fillRect).toHaveBeenLastCalledWith(12, 84, 10, 10);
    expect(fillColors).toStrictEqual(["#ffffff", "rgb(255, 0, 0)"]);
  });

  it("reports a failed export when the canvas has no 2D context", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    vi.spyOn(globalThis.Image.prototype, "src", "set").mockImplementation(function stubSrc() {
      queueMicrotask(() => this.onload?.(new Event("load")));
    });
    const createObjectURL = vi.fn(() => "blob:mock-url");
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL: vi.fn() });

    render(
      <>
        <FakeChart name="Passenger delay over time" />
        <ExportControl />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Export" }));

    await vi.waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe('Export failed for "Passenger delay over time"'));
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("exports the selected chart's SVG when SVG format is chosen", async () => {
    const objectUrl = "blob:mock-url";
    const createObjectURL = vi.fn((blob: Blob) => { expect(blob).toBeInstanceOf(Blob); return objectUrl; });
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    render(
      <>
        <FakeChart name="Passenger delay over time" />
        <ExportControl />
      </>,
    );

    fireEvent.change(screen.getByLabelText("Format"), { target: { value: "svg" } });
    fireEvent.click(screen.getByRole("button", { name: "Export" }));

    await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    const [blob] = createObjectURL.mock.calls[0];
    expect(blob.type).toBe("image/svg+xml");
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith(objectUrl);
    await vi.waitFor(() => expect(screen.getByRole("status").textContent).toContain("Passenger delay over time"));
  });

  it("does not show a data export button when the chart has no rows (#306)", () => {
    render(
      <>
        <FakeChart name="Passenger delay over time" />
        <ExportControl />
      </>,
    );

    expect(screen.queryByRole("button", { name: "Export data (CSV)" })).toBeNull();
  });

  it("exports the chart's data as CSV with the run's metadata from the results endpoint (#306, #307)", async () => {
    const { createObjectURL, names } = stubDownload();
    vi.stubEnv("VITE_API_URL", "http://api.test");
    const results = { run_settings: { parameters: { transfer_volume: 120 } }, seed: 42, replication_count: 1 };
    const fetchSpy = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(results)));
    vi.stubGlobal("fetch", fetchSpy);
    usePlaybackStore.setState({ runStatus: "simulated", data: { run_id: "abc" } as StationViewData });

    render(
      <>
        <FakeChart name="Passenger delay over time" rows={DELAY_ROWS} />
        <ExportControl />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Export data (CSV)" }));

    await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    expect(fetchSpy).toHaveBeenCalledWith("http://api.test/simulation/runs/abc/results");
    expect(names).toStrictEqual(["passenger-delay-over-time-export.csv"]);
    const [blob] = createObjectURL.mock.calls[0];
    expect(blob.type).toBe("text/csv");
    expect((await blob.text()).split("\n")).toStrictEqual([
      "# seed,42",
      "# replication_count,1",
      '# run_settings.parameters,"{""transfer_volume"":120}"',
      "",
      "time_s,average_passenger_delay_s,passenger_count",
      "0,1.5,4",
      "300,2.5,6",
    ]);
  });

  it.each([["(Passenger) delay!", "passenger-delay"], ["!!!", "chart"]])(
    "names the file for a chart called %s as %s", async (name, stem) => {
      const { createObjectURL, names } = stubDownload();
      render(
        <>
          <FakeChart name={name} rows={DELAY_ROWS} />
          <ExportControl />
        </>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Export data (CSV)" }));

      await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
      expect(names).toStrictEqual([`${stem}-export.csv`]);
    });

  it("exports a mock run's CSV without asking the API for metadata", async () => {
    const { createObjectURL } = stubDownload();
    vi.stubEnv("VITE_API_URL", "http://api.test");
    const fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchSpy);

    render(
      <>
        <FakeChart name="Passenger delay over time" rows={DELAY_ROWS} />
        <ExportControl />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Export data (CSV)" }));

    await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    expect(fetchSpy).not.toHaveBeenCalled();
    const [blob] = createObjectURL.mock.calls[0];
    expect((await blob.text()).startsWith("time_s,")).toBe(true);
  });

  it("exports the rows the chart has when clicked, not the ones it had when found", async () => {
    const { createObjectURL } = stubDownload();
    render(
      <>
        <FakeChart name="Passenger delay over time" rows={DELAY_ROWS} />
        <ExportControl />
      </>,
    );
    // A rerun with the same bucket count only updates the attribute; no node is added
    const chart = screen.getByRole("region", { name: "Passenger delay over time" });
    chart.dataset.exportRows = JSON.stringify([{ time_s: 0, average_passenger_delay_s: 9, passenger_count: 1 }]);

    fireEvent.click(screen.getByRole("button", { name: "Export data (CSV)" }));

    await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    const [blob] = createObjectURL.mock.calls[0];
    expect(await blob.text()).toBe("time_s,average_passenger_delay_s,passenger_count\n0,9,1");
  });

  it("switches which chart is exported when a different one is selected", async () => {
    const { imageSources } = stubCanvasRasterization();
    const createObjectURL = vi.fn<(blob: Blob) => string>(() => "blob:mock-url");
    vi.stubGlobal("URL", { ...URL, createObjectURL, revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    render(
      <>
        <FakeChart name="Passenger delay over time" />
        <FakeChart name="Replication comparison" />
        <ExportControl />
      </>,
    );

    fireEvent.change(screen.getByRole("combobox", { name: "Export chart" }), {
      target: { value: "Replication comparison" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Export" }));

    await vi.waitFor(() => expect(screen.getByRole("status").textContent).toContain("Replication comparison"));
    // The chart drawn into the PNG, not just the status text, is the second one
    const drawn = decodeURIComponent(imageSources[0]);
    expect(drawn).toContain("Replication comparison");
    expect(drawn).not.toContain("Passenger delay over time");
    expect(createObjectURL).toHaveBeenCalledTimes(1);
  });
});
