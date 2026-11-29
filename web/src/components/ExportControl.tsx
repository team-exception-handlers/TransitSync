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
 * page's stylesheet), the clone is drawn into an offscreen canvas at its
 * natural size, and the canvas is serialized to a PNG blob. Labels and the
 * legend are plain SVG text/shape nodes inside the same container, so they
 * are captured by the same inlining and draw step as the rest of the chart.
 */
import { useCallback, useEffect, useState } from "react";
import "./export-control.css";

const CHART_SELECTOR = "[data-export-chart]";
type ExportFormat = "svg" | "png";

interface ChartEntry {
  readonly name: string;
  readonly element: HTMLElement;
}

/** Read every exportable chart container present in the document right now. */
function discoverCharts(root: ParentNode): ChartEntry[] {
  return Array.from(root.querySelectorAll<HTMLElement>(CHART_SELECTOR))
    .map((element) => ({ element, name: element.getAttribute("aria-label") ?? "" }))
    .filter((entry): entry is ChartEntry => entry.name.length > 0);
}

/** Inline every element's computed style onto itself, recursively, in place. */
function inlineComputedStyles(root: SVGElement, source: SVGElement): void {
  const computed = getComputedStyle(source);
  const declarations = Array.from(computed)
    .map((property) => `${property}:${computed.getPropertyValue(property)}`)
    .join(";");
  root.setAttribute("style", declarations);
  const rootChildren = Array.from(root.children) as SVGElement[];
  const sourceChildren = Array.from(source.children) as SVGElement[];
  rootChildren.forEach((child, index) => {
    const sourceChild = sourceChildren[index];
    if (sourceChild) inlineComputedStyles(child, sourceChild);
  });
}

/** Serialize an SVG element (with styles inlined) to a data URL string. */
function svgToDataUrl(svg: SVGElement): string {
  const markup = new XMLSerializer().serializeToString(svg);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
}

/** Rasterize an SVG chart to a PNG blob, preserving labels, legend and fonts. */
async function svgToPngBlob(svg: SVGSVGElement): Promise<Blob> {
  const rect = svg.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width || Number(svg.getAttribute("width")) || 800));
  const height = Math.max(1, Math.round(rect.height || Number(svg.getAttribute("height")) || 400));

  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  inlineComputedStyles(clone, svg);

  const image = new Image(width, height);
  const loaded = new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("Failed to rasterize chart SVG"));
  });
  image.src = svgToDataUrl(clone);
  await loaded;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas 2D context unavailable");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);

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
  const safeName = entry.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase().replace(/^-+|-+$/g, "") || "chart";

  let blob: Blob;
  let extension: string;
  if (svg && format === "png") {
    blob = await svgToPngBlob(svg);
    extension = "png";
  } else if (svg) {
    blob = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" });
    extension = "svg";
  } else {
    blob = new Blob([entry.element.textContent ?? ""], { type: "text/plain" });
    extension = "txt";
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${safeName}-export.${extension}`;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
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

  if (charts.length === 0) return null;

  const handleExport = () => {
    const entry = charts.find((chart) => chart.name === selected);
    if (!entry) return;
    downloadChart(entry, format)
      .then(() => setStatus(`Export started for "${entry.name}"`))
      .catch(() => setStatus(`Export failed for "${entry.name}"`));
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
      <span role="status" className="export-control-status">{status}</span>
    </div>
  );
}
