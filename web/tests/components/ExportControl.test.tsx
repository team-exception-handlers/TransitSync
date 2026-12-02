// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ExportControl } from "../../src/components/ExportControl";

/** A fake chart container using the same opt-in convention as a real chart.
 * Each SVG carries its own name, so a test can tell which one was exported. */
function FakeChart({ name }: Readonly<{ name: string }>) {
  return (
    <section aria-label={name} data-export-chart>
      <svg width="10" height="10"><title>{name}</title></svg>
    </section>
  );
}

/** Stub canvas 2D context and toBlob so PNG export runs without a real renderer.
 * Keeps each SVG data URL drawn, so a test can tell which chart went into the PNG. */
function stubCanvasRasterization() {
  const imageSources: string[] = [];
  const fillRect = vi.fn();
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillStyle: "",
    fillRect,
    drawImage,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback) => {
    callback(new Blob(["png-bytes"], { type: "image/png" }));
  });
  vi.spyOn(globalThis.Image.prototype, "src", "set").mockImplementation(function stubSrc(value: string) {
    imageSources.push(value);
    // Fire onload asynchronously, like a real image decode would.
    queueMicrotask(() => this.onload?.(new Event("load")));
  });
  return { fillRect, drawImage, imageSources };
}

describe("Results view export control (#304, #305)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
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
    stubCanvasRasterization();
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

    await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
    const [blob] = createObjectURL.mock.calls[0];
    expect(blob.type).toBe("image/png");
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith(objectUrl);
    await vi.waitFor(() => expect(screen.getByRole("status").textContent).toContain("Passenger delay over time"));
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
