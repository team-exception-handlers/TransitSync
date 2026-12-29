// AI contribution: 50% or more AI-generated
/**
 * One Export control for the Results view (#304, Task 6.7.1; PNG export
 * added for #305, Task 6.7.2). It finds every exportable chart currently on
 * the page by the name on its container, so it never depends on any
 * specific chart: a chart opts in by marking its container with
 * `data-export-chart` and an `aria-label`, and this control picks it up
 * automatically, including charts added later.
 *
 * PNG export rasterizes the chart's SVG: every element's computed style is
 * inlined onto a clone (so colors, strokes and fonts survive outside the
 * page's stylesheet), and the clone is drawn into an offscreen canvas scaled
 * by devicePixelRatio, so the PNG stays sharp on high-DPI screens and in
 * print. The title, subtitle and Recharts legend are HTML outside the <svg>,
 * so they are read from the container and drawn as text above and below it.
 */
import { useCallback, useEffect, useState } from "react";
import { rowsToCsv, type ExportMetadata } from "../lib/csv";
import { fetchExportMetadata } from "../lib/simulation-api";
import { usePlaybackStore } from "../store/use-playback-store";
import "./export-control.css";

const CHART_SELECTOR = "[data-export-chart]";
type ExportFormat = "svg" | "png";

// PNG layout in CSS pixels: padding, and one line per title, subtitle or legend entry
const PAD = 12;
const LINE = 20;
const TEXT_COLOR = "#1f2933";

/** One chart the control can export: its visible name and its container. */
interface ChartEntry {
  readonly name: string;
  readonly element: HTMLElement;
  /** Underlying data rows (#306), opted into via `data-export-rows` JSON; absent means no CSV. */
  readonly rows: readonly Record<string, unknown>[] | undefined;
}

/** Parse a chart container's opt-in `data-export-rows` JSON, if present and valid. */
function readExportRows(element: HTMLElement): Record<string, unknown>[] | undefined {
  const raw = element.dataset.exportRows;
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Record<string, unknown>[]) : undefined;
  } catch {
    return undefined;
  }
}

/** Read every exportable chart container present in the document right now. */
function discoverCharts(root: ParentNode): ChartEntry[] {
  return Array.from(root.querySelectorAll<HTMLElement>(CHART_SELECTOR))
    .map((element) => ({
      element,
      name: element.getAttribute("aria-label") ?? "",
      rows: readExportRows(element),
    }))
    .filter((entry) => entry.name.length > 0);
}

/** A chart's safe file-name stem, shared by every export format for this control. */
function safeFileName(name: string): string {
  // The first replace already turns every run of other characters into one hyphen,
  // so each end has at most one.
  return name.replace(/[^a-z0-9]+/gi, "-").toLowerCase().replace(/^-|-$/g, "") || "chart";
}

function triggerDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Inline every element's computed style onto itself, recursively, in place. */
function inlineComputedStyles(root: SVGElement, source: SVGElement): void {
  // Styles come from the page's stylesheet, which an <img> of the SVG can't see
  const computed = getComputedStyle(source);
  const declarations = Array.from(computed)
    .map((property) => `${property}:${computed.getPropertyValue(property)}`)
    .join(";");
  root.setAttribute("style", declarations);
  // The clone has the same tree as the source, so children pair up by index
  const rootChildren = Array.from(root.children) as SVGElement[];
  const sourceChildren = Array.from(source.children) as SVGElement[];
  rootChildren.forEach((child, index) => {
    const sourceChild = sourceChildren[index];
    if (sourceChild) inlineComputedStyles(child, sourceChild);
  });
}

/** Text a chart shows as HTML outside its <svg>, drawn into the PNG (#305). */
interface ChartLabels {
  readonly title: string;
  readonly subtitle: string | null;
  readonly legend: readonly { readonly text: string; readonly color: string }[];
}

/**
 * Read the container's heading (or its name), the element right after the
 * heading as a subtitle, and every Recharts legend item with its color.
 */
function readChartLabels(container: HTMLElement, name: string): ChartLabels {
  // No heading (for example a bare chart) falls back to the container's name
  const heading = container.querySelector("h1, h2, h3");
  const legend = Array.from(container.querySelectorAll<HTMLElement>(".recharts-legend-item"))
    .map((item) => {
      const label = item.querySelector<HTMLElement>(".recharts-legend-item-text") ?? item;
      return { text: label.textContent?.trim() ?? "", color: getComputedStyle(label).color || TEXT_COLOR };
    })
    .filter((entry) => entry.text.length > 0);
  return {
    title: heading?.textContent?.trim() || name,
    subtitle: heading?.nextElementSibling?.textContent?.trim() || null,
    legend,
  };
}

/** Draw the title and subtitle above the chart, and the legend below it. */
function drawLabels(
  context: CanvasRenderingContext2D, labels: ChartLabels, chartBottom: number,
): void {
  context.fillStyle = TEXT_COLOR;
  context.font = "bold 16px sans-serif";
  context.fillText(labels.title, PAD, PAD + 14);
  if (labels.subtitle) {
    context.font = "12px sans-serif";
    context.fillText(labels.subtitle, PAD, PAD + 14 + LINE);
  }
  context.font = "12px sans-serif";
  // One legend entry per line: a colour square, then its text
  labels.legend.forEach((entry, index) => {
    const baseline = chartBottom + (index + 1) * LINE;
    context.fillStyle = entry.color;
    context.fillRect(PAD, baseline - 10, 10, 10);
    context.fillStyle = TEXT_COLOR;
    context.fillText(entry.text, PAD + 16, baseline);
  });
}

/** Serialize an SVG element (with styles inlined) to a data URL string. */
function svgToDataUrl(svg: SVGElement): string {
  const markup = new XMLSerializer().serializeToString(svg);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
}

/** Rasterize an SVG chart and its labels to a PNG blob at the screen's pixel ratio. */
async function svgToPngBlob(svg: SVGSVGElement, labels: ChartLabels): Promise<Blob> {
  // Size from the rendered chart; the width/height attributes, then 800 x 400, are
  // fallbacks for when it has no layout yet (hidden, or in a test environment)
  const rect = svg.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width || Number(svg.getAttribute("width")) || 800));
  const height = Math.max(1, Math.round(rect.height || Number(svg.getAttribute("height")) || 400));

  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  inlineComputedStyles(clone, svg);

  // The browser decodes the SVG as an image, which is what a canvas can draw
  const image = new Image(width, height);
  const loaded = new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("Failed to rasterize chart SVG"));
  });
  image.src = svgToDataUrl(clone);
  await loaded;

  // Room for the title (and subtitle) above the chart and the legend below it
  const headerHeight = PAD + LINE + (labels.subtitle ? LINE : 0) + PAD;
  const legendHeight = labels.legend.length > 0 ? labels.legend.length * LINE + PAD : 0;
  const totalHeight = headerHeight + height + legendHeight;
  const ratio = window.devicePixelRatio || 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(totalHeight * ratio);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas 2D context unavailable");
  // Drawing stays in CSS pixels; the scale makes each one ratio device pixels
  context.scale(ratio, ratio);
  // A white background, so the PNG isn't transparent in a report or slide
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, totalHeight);
  context.drawImage(image, 0, headerHeight, width, height);
  drawLabels(context, labels, headerHeight + height);

  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Failed to encode chart PNG"));
    }, "image/png");
  });
}

/** Serialize a chart container to a downloadable file in the chosen format. */
async function downloadChart(entry: ChartEntry, format: ExportFormat): Promise<void> {
  const svg = entry.element.querySelector("svg");
  // A container without an <svg> still exports its text rather than nothing
  let blob: Blob;
  let extension: string;
  if (svg && format === "png") {
    blob = await svgToPngBlob(svg, readChartLabels(entry.element, entry.name));
    extension = "png";
  } else if (svg) {
    blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
    extension = "svg";
  } else {
    blob = new Blob([entry.element.textContent ?? ""], { type: "text/plain" });
    extension = "txt";
  }
  triggerDownload(blob, `${safeFileName(entry.name)}-export.${extension}`);
}

/**
 * Download a chart's underlying data as CSV (#306), with the run's export
 * metadata (run settings, seed, replication count) added by #307 as leading
 * comment rows.
 */
function downloadCsv(entry: ChartEntry, metadata: ExportMetadata | undefined): void {
  // Read at click time: a rerun can change the rows without re-adding the chart
  const rows = readExportRows(entry.element);
  if (!rows) return;
  const csv = rowsToCsv(rows, metadata);
  triggerDownload(new Blob([csv], { type: "text/csv" }), `${safeFileName(entry.name)}-export.csv`);
}

/** List every results chart by its container's name and export the chosen one. */
export function ExportControl() {
  const [charts, setCharts] = useState<readonly ChartEntry[]>([]);
  const [selected, setSelected] = useState<string>("");
  const [format, setFormat] = useState<ExportFormat>("png");
  const [status, setStatus] = useState<string>("");

  const refresh = useCallback(() => {
    const found = discoverCharts(document);
    setCharts(found);
    setSelected((current) => (found.some((chart) => chart.name === current) ? current : (found[0]?.name ?? "")));
  }, []);

  useEffect(() => {
    // Sibling chart containers are external DOM state this component does
    // not own, so an effect is the right place both to read them once they
    // exist after mount and to resync when results load or change charts.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [refresh]);

  // Only a simulated run has results on the API; a mock run exports without metadata
  const runId = usePlaybackStore((state) =>
    state.runStatus === "simulated" ? state.data?.run_id : undefined,
  );

  if (charts.length === 0) return null;

  const entry = charts.find((chart) => chart.name === selected);

  // Rasterizing is async, so the status only says "started" once the file is saved
  const handleExport = () => {
    if (!entry) return;
    downloadChart(entry, format)
      .then(() => setStatus(`Export started for "${entry.name}"`))
      .catch(() => setStatus(`Export failed for "${entry.name}"`));
  };

  const handleExportCsv = () => {
    if (!entry) return;
    setStatus(`Data export started for "${entry.name}"`);
    const metadata = runId
      ? fetchExportMetadata(runId).catch(() => undefined)
      : Promise.resolve(undefined);
    void metadata.then((found) => downloadCsv(entry, found));
  };

  return (
    <div className="panel export-control" aria-label="Export chart">
      <label htmlFor="export-control-chart">Export chart</label>
      <select
        id="export-control-chart"
        value={selected}
        onChange={(event) => setSelected(event.target.value)}
      >
        {charts.map((chart) => (
          <option key={chart.name} value={chart.name}>{chart.name}</option>
        ))}
      </select>
      <label htmlFor="export-control-format">Format</label>
      <select
        id="export-control-format"
        value={format}
        onChange={(event) => setFormat(event.target.value as ExportFormat)}
      >
        <option value="png">PNG image</option>
        <option value="svg">SVG</option>
      </select>
      <button type="button" onClick={handleExport}>Export</button>
      {entry?.rows && (
        <button type="button" onClick={handleExportCsv}>Export data (CSV)</button>
      )}
      {/* <output> is natively a status region, so no ARIA role is needed (Sonar S6819) */}
      <output className="export-control-status">{status}</output>
    </div>
  );
}
