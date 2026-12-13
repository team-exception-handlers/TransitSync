// AI contribution: 50% or more AI-generated
/**
 * Parse GET /simulation/sensitivity/{connection_id} (Task 9.1.4) and turn it
 * into tornado-chart rows (Task 9.1.1). Each row has two bars that start at
 * the default result: one to the low-value result and one to the high-value
 * result, so the chart shows which way each input pushes the connection rate.
 */
import {
  normalizeClassification,
  type ConfidenceClassification,
} from "../types/provenance";

export interface SensitivityPoint {
  parameter_value: number;
  /** Percent of affected passengers who made the connection; null when none were affected. */
  successful_connection_rate: number | null;
  successful_connections: number;
  total_affected_passengers: number;
}

export interface SensitivityParameterResult {
  rank: number;
  parameter: string;
  unit: string;
  classification: ConfidenceClassification | null;
  source_name: string;
  source_link: string;
  low: SensitivityPoint;
  default: SensitivityPoint;
  high: SensitivityPoint;
  /** Absolute low-to-high change in percentage points; null when a rate is undefined. */
  effect: number | null;
}

export interface SensitivityAnalysis {
  connection_id: string;
  parameters: SensitivityParameterResult[];
}

/**
 * One chart row: [smaller, larger] ranges in percent. One end of each range
 * is the default result; the other is the low- or high-value result.
 */
export interface TornadoRow {
  parameter: string;
  label: string;
  lowRange: [number, number];
  highRange: [number, number];
  result: SensitivityParameterResult;
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isRate = (value: unknown): value is number | null =>
  value === null || (isNumber(value) && value >= 0 && value <= 100);

const isCount = (value: unknown): value is number =>
  isNumber(value) && Number.isSafeInteger(value) && value >= 0;

function isPoint(value: unknown): value is SensitivityPoint {
  if (typeof value !== "object" || value === null) return false;
  const point = value as Record<string, unknown>;
  return isNumber(point.parameter_value)
    && isRate(point.successful_connection_rate)
    && isCount(point.successful_connections)
    && isCount(point.total_affected_passengers)
    && point.successful_connections <= point.total_affected_passengers;
}

function parseParameter(value: unknown): SensitivityParameterResult {
  if (typeof value !== "object" || value === null) {
    throw new TypeError("Invalid sensitivity parameter");
  }
  const item = value as Record<string, unknown>;
  const valid = typeof item.parameter === "string" && item.parameter !== ""
    && typeof item.unit === "string"
    && typeof item.source_name === "string"
    && typeof item.source_link === "string"
    && isCount(item.rank) && item.rank >= 1
    && isPoint(item.low) && isPoint(item.default) && isPoint(item.high)
    && (item.effect === null || (isNumber(item.effect) && item.effect >= 0));
  if (!valid) throw new TypeError("Invalid sensitivity parameter");
  return {
    ...(item as unknown as SensitivityParameterResult),
    // An unknown label shows the "Unspecified" badge instead of failing the chart.
    classification: normalizeClassification(item.classification as string | null),
  };
}

/** Reject a response for another connection or one with malformed points. */
export function parseSensitivityAnalysis(
  value: unknown,
  connectionId: string,
): SensitivityAnalysis {
  if (typeof value !== "object" || value === null) {
    throw new TypeError("Invalid sensitivity results");
  }
  const body = value as Record<string, unknown>;
  if (body.connection_id !== connectionId || !Array.isArray(body.parameters)) {
    throw new TypeError("Sensitivity results do not match the requested connection");
  }
  return { connection_id: connectionId, parameters: body.parameters.map(parseParameter) };
}

/** Readable names; an unlisted parameter falls back to its key with spaces. */
const PARAMETER_LABELS: Record<string, string> = {
  transfer_volume: "Transfer volume",
  onboard_load: "Onboard load",
  walking_mean_s: "Mean walking time",
};

export function parameterLabel(parameter: string): string {
  return PARAMETER_LABELS[parameter] ?? parameter.replaceAll("_", " ");
}

/**
 * Rows for parameters whose three rates are defined, biggest effect first.
 * The API already ranks them; sorting again keeps the chart right if it
 * receives an unranked list. Ties keep the API order (Array.sort is stable).
 */
export function tornadoRows(analysis: SensitivityAnalysis): TornadoRow[] {
  const rows: TornadoRow[] = [];
  for (const result of analysis.parameters) {
    const low = result.low.successful_connection_rate;
    const base = result.default.successful_connection_rate;
    const high = result.high.successful_connection_rate;
    if (low === null || base === null || high === null) continue;
    rows.push({
      parameter: result.parameter,
      label: parameterLabel(result.parameter),
      lowRange: span(base, low),
      highRange: span(base, high),
      result,
    });
  }
  const effect = ({ result }: TornadoRow) => Math.abs(
    (result.high.successful_connection_rate ?? 0)
    - (result.low.successful_connection_rate ?? 0),
  );
  return rows.sort((a, b) => effect(b) - effect(a));
}

/** Recharts draws a range bar from its first to its second value, so keep them ordered. */
function span(a: number, b: number): [number, number] {
  return a <= b ? [a, b] : [b, a];
}

/** Parameters left out of the chart because a run had no affected passengers. */
export function undefinedResults(
  analysis: SensitivityAnalysis,
): SensitivityParameterResult[] {
  return analysis.parameters.filter((result) =>
    [result.low, result.default, result.high].some(
      (point) => point.successful_connection_rate === null,
    ));
}
