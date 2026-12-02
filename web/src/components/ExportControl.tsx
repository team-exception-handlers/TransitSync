// AI contribution: 50% or more AI-generated
/**
 * One Export control for the Results view (#304, Task 6.7.1). It finds every
 * exportable chart currently on the page by the name on its container, so it
 * never depends on any specific chart: a chart opts in by marking its
 * container with `data-export-chart` and an `aria-label`, and this control
 * picks it up automatically, including charts added later.
 */
import { useCallback, useEffect, useState } from "react";
import { rowsToCsv, type ExportMetadata } from "../lib/csv";
import { fetchExportMetadata } from "../lib/simulation-api";
import { usePlaybackStore } from "../store/usePlaybackStore";
import "./export-control.css";

const CHART_SELECTOR = "[data-export-chart]";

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
  return name.replace(/[^a-z0-9]+/gi, "-").toLowerCase().replace(/^-+|-+$/g, "") || "chart";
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

/** Serialize a chart container to a downloadable file, preferring its SVG. */
function downloadChart(entry: ChartEntry): void {
  const svg = entry.element.querySelector("svg");
  const safeName = safeFileName(entry.name);
  const blob = svg
    ? new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml" })
    : new Blob([entry.element.textContent ?? ""], { type: "text/plain" });
  const extension = svg ? "svg" : "txt";
  triggerDownload(blob, `${safeName}-export.${extension}`);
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

  const handleExport = () => {
    if (!entry) return;
    downloadChart(entry);
    setStatus(`Export started for "${entry.name}"`);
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
      <button type="button" onClick={handleExport}>Export</button>
      {entry?.rows && (
        <button type="button" onClick={handleExportCsv}>Export data (CSV)</button>
      )}
      <span role="status" className="export-control-status">{status}</span>
    </div>
  );
}
