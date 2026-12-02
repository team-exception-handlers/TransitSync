// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ExportControl } from "../../src/components/ExportControl";
import { usePlaybackStore } from "../../src/store/usePlaybackStore";
import type { StationViewData } from "../../src/types/stationView";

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
      <svg><title>{name}</title></svg>
    </section>
  );
}

describe("Results view export control (#304)", () => {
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

  it("exports the selected chart's SVG as a downloadable file", () => {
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

    fireEvent.click(screen.getByRole("button", { name: "Export" }));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const [blob] = createObjectURL.mock.calls[0];
    expect(blob.type).toBe("image/svg+xml");
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith(objectUrl);
    expect(screen.getByRole("status").textContent).toContain("Passenger delay over time");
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

    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "Replication comparison" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Export" }));

    // The downloaded file itself, not just the status text, is the second chart
    const [blob] = createObjectURL.mock.calls[0];
    const exported = await blob.text();
    expect(exported).toContain("<title>Replication comparison</title>");
    expect(exported).not.toContain("Passenger delay over time");
    expect(screen.getByRole("status").textContent).toContain("Replication comparison");
  });
});
