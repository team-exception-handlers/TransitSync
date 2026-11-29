// AI contribution: 50% or more AI-generated
/**
 * One Export control for the Results view (#304, Task 6.7.1). It finds every
 * exportable chart currently on the page by the name on its container, so it
 * never depends on any specific chart: a chart opts in by marking its
 * container with `data-export-chart` and an `aria-label`, and this control
 * picks it up automatically, including charts added later.
 */
import { useCallback, useEffect, useState } from "react";
import "./export-control.css";

const CHART_SELECTOR = "[data-export-chart]";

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

/** Serialize a chart container to a downloadable file, preferring its SVG. */
function downloadChart(entry: ChartEntry): void {
  const svg = entry.element.querySelector("svg");
  const safeName = entry.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase().replace(/^-+|-+$/g, "") || "chart";
  const blob = svg
    ? new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" })
    : new Blob([entry.element.textContent ?? ""], { type: "text/plain" });
  const extension = svg ? "svg" : "txt";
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
    downloadChart(entry);
    setStatus(`Export started for "${entry.name}"`);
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
      <button type="button" onClick={handleExport}>Export</button>
      <span role="status" className="export-control-status">{status}</span>
    </div>
  );
}
