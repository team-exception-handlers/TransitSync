// AI contribution: 50% or more AI-generated
/** Build a CSV file for a chart's underlying data (#306), with export metadata
 * (run settings, seed, replication count) added by #307 as leading comment
 * rows so the file is self-describing without breaking tabular parsing. */

/** Quote a CSV field only when it needs it, per RFC 4180. */
function csvField(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvRow(values: readonly unknown[]): string {
  return values.map(csvField).join(",");
}

export interface ExportMetadata {
  readonly run_settings?: Record<string, unknown>;
  readonly seed?: number;
  readonly replication_count?: number;
}

/**
 * Leading "# key,value" rows describing what produced the run, then a blank
 * line. Each is a quoted CSV row, so a nested setting stays two cells in a
 * spreadsheet, and tools that skip "#" lines (pandas comment="#") still can.
 */
function metadataLines(metadata: ExportMetadata | undefined): string[] {
  if (!metadata) return [];
  const lines: string[] = [];
  if (metadata.seed !== undefined) lines.push(csvRow(["# seed", metadata.seed]));
  if (metadata.replication_count !== undefined) {
    lines.push(csvRow(["# replication_count", metadata.replication_count]));
  }
  if (metadata.run_settings) {
    for (const [key, value] of Object.entries(metadata.run_settings)) {
      lines.push(csvRow([`# run_settings.${key}`, JSON.stringify(value)]));
    }
  }
  return lines.length > 0 ? [...lines, ""] : lines;
}

/**
 * Serialize chart rows (array of flat objects) to CSV text: metadata comment
 * rows, then one header row from the first row's keys, then one row per record.
 */
export function rowsToCsv(
  rows: readonly Record<string, unknown>[],
  metadata?: ExportMetadata,
): string {
  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
  const lines = [
    ...metadataLines(metadata),
    csvRow(columns),
    ...rows.map((row) => csvRow(columns.map((column) => row[column]))),
  ];
  return lines.join("\n");
}
