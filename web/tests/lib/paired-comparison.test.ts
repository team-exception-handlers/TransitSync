// AI contribution: 50% or more AI-generated
// Request, response checks and chart points of the paired comparison (US-6.2, #276, #278, #545)
import { describe, expect, it, vi } from "vitest";

import {
  averagedSeries,
  holdingChangedNothing,
  isCutShort,
  parsePairedComparison,
  runPairedComparison,
  type PairedComparison,
  type StrategyBucket,
} from "../../src/lib/paired-comparison";
import { buildRunRequest, DEFAULT_RUN_SETTINGS } from "../../src/lib/run-settings";
import { SimulationRunError } from "../../src/lib/simulation-api";
// A real response; tests/api/test_web_paired_fixture.py checks its shape
import captured from "../fixtures/paired-comparison-response.json";

const CONNECTION = "gare_centrale_bonaventure-rem-orange";
const baseUrl = "http://api.test";

// One strategy's bucket in the API's shape, by default with nobody cut short
const bucket = (start_s: number, mean_s: number | null, range: unknown, changes: object = {}) => ({
  start_s, end_s: start_s + 300, replications_used: 4, mean_s, confidence_interval_s: range,
  capped_passengers: 0, left_out_passengers: 0, passengers: 20, ...changes,
});

// A bucket where nobody left in any run
const nobodyLeft = (start_s: number, changes: object = {}) =>
  bucket(start_s, null, null, { replications_used: 0, left_out_passengers: 5, passengers: 5, ...changes });

// 4 runs at 90%, so a hard-coded 10 or 95% cannot pass
function body(holding: unknown[] = [bucket(0, 200, [190, 210])],
  noHolding: unknown[] = [bucket(0, 240, [225, 255])]) {
  return {
    connection_id: CONNECTION,
    holding_strategy: "connection_protection",
    metric: "time_to_depart_s",
    // 200 - 240 = -40 s, in 3 of the 4 runs
    statistics: {
      replications: 4, confidence_level: 0.9,
      replications_used: 3, mean_difference_s: -40, confidence_interval_s: [-55, -25],
    },
    holding: { mean_s: 200, buckets: holding },
    no_holding: { mean_s: 240, buckets: noHolding },
  };
}

// The same body with other overall numbers; `means` are holding, then no holding
function withDifference(statistics: object, means: readonly [unknown, unknown] = [200, 240]) {
  const base = body();
  return {
    ...base,
    statistics: { ...base.statistics, ...statistics },
    holding: { ...base.holding, mean_s: means[0] },
    no_holding: { ...base.no_holding, mean_s: means[1] },
  };
}

function jsonResponse(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status, headers: { "Content-Type": "application/json" },
  });
}

describe("parsePairedComparison", () => {
  it("reads a response captured from the real endpoint", () => {
    const result = parsePairedComparison(captured, CONNECTION);

    expect(result.holdingStrategy).toBe("connection_protection");
    expect(result.replications).toBe(3);
    expect(result.confidenceLevel).toBe(0.95);
    // One hour has twelve 5-minute buckets
    expect(result.holding).toHaveLength(12);
    // Numbers read off the saved file
    expect(result.holding[0]).toStrictEqual({
      start_s: 0, runs_used: 3, mean_s: 272.7677039140454, range_s: [262.554643455475, 282.9807643726158],
      capped: 0, left_out: 0, passengers: 234,
    });
    expect(result.noHolding[0].mean_s).toBe(266.03120193364094);
    // The summary board's ranges (#476); time ranges stop at 0
    expect(result.summaryRanges?.connections_gained.mean).toBe(32.333333333333336);
    expect(result.summaryRanges?.time_saved_s.confidence_interval?.[0]).toBe(0);
    // The last bucket, of 183: 3 passengers left with holding only, and 173 in neither run
    expect(result.holding[11]).toMatchObject({ capped: 0, left_out: 173, passengers: 183 });
    expect(result.noHolding[11]).toMatchObject({ capped: 3, left_out: 173 });
  });

  it("reads a bucket where nobody left as having no average", () => {
    const result = parsePairedComparison(body([nobodyLeft(3300)], [nobodyLeft(3300)]), CONNECTION);

    const expected = {
      start_s: 3300, runs_used: 0, mean_s: null, range_s: null, capped: 0, left_out: 5, passengers: 5,
    };
    expect(result.holding).toStrictEqual([expected]);
    expect(result.noHolding).toStrictEqual([expected]);
  });

  it("takes the run count and confidence level from the response", () => {
    const result = parsePairedComparison(body(), CONNECTION);

    expect(result.replications).toBe(4);
    expect(result.confidenceLevel).toBe(0.9);
  });

  it("keeps a missing range as null, but a zero-width range at zero as a range", () => {
    const result = parsePairedComparison(
      body([bucket(0, 0, [0, 0])], [bucket(0, 240, null)]), CONNECTION,
    );

    expect(result.holding[0].range_s).toStrictEqual([0, 0]);
    expect(result.noHolding[0].range_s).toBeNull();
  });

  it("reads the captured response's difference between the strategies", () => {
    // Numbers read off the saved file: 227.54 - 232.86 = -5.32 s
    expect(parsePairedComparison(captured, CONNECTION).difference).toStrictEqual({
      holding_mean_s: 227.54213979470524, no_holding_mean_s: 232.8629303972892,
      difference_s: -5.320790602583945, range_s: [-14.657687046495305, 4.016105841327415], runs_used: 3,
    });
  });

  it("keeps a difference without a range when only one run had passengers", () => {
    const payload = withDifference({ replications_used: 1, confidence_interval_s: null });

    expect(parsePairedComparison(payload, CONNECTION).difference)
      .toMatchObject({ difference_s: -40, range_s: null, runs_used: 1 });
  });

  it("has no difference when no run had a passenger to compare", () => {
    const payload = withDifference(
      { replications_used: 0, mean_difference_s: null, confidence_interval_s: null }, [null, null]);

    expect(parsePairedComparison(payload, CONNECTION).difference).toBeNull();
  });

  it.each([
    ["the sign flipped", withDifference({ mean_difference_s: 40, confidence_interval_s: [25, 55] })],
    // 200 - 240 is -40 s; only rounding may separate them
    ["a value slightly off its two means", withDifference({ mean_difference_s: -40.01 })],
    ["a value outside its range", withDifference({ confidence_interval_s: [-35, -25] })],
    ["no value although runs were used", withDifference({ mean_difference_s: null })],
    ["every value missing although runs were used",
      withDifference({ mean_difference_s: null, confidence_interval_s: null }, [null, null])],
    ["a value although no run was used", withDifference({ replications_used: 0 })],
    ["a missing run count", withDifference({ replications_used: undefined })],
    ["a missing range", withDifference({ confidence_interval_s: undefined })],
    ["no holding mean", withDifference({}, [null, 240])],
    ["a no-holding mean sent as text", withDifference({}, [200, "240"])],
  ])("rejects a difference with %s", (_name, payload) => {
    expect(() => parsePairedComparison(payload, CONNECTION))
      .toThrow(new TypeError("Invalid paired comparison difference"));
  });

  const good = [bucket(0, 200, [190, 210])];
  it.each([
    ["a body that is not an object", "text", "Invalid paired comparison response"],
    ["another connection", { ...body(), connection_id: "mcgill-rem-green" },
      "Paired comparison is for another connection"],
    ["another metric", { ...body(), metric: "delay_s" }, "Invalid paired comparison metric"],
    ["an empty strategy name", { ...body(), holding_strategy: "" }, "Invalid paired comparison strategy"],
    ["no replications", { ...body(), statistics: { replications: 0, confidence_level: 0.9 } },
      "Invalid paired comparison replications"],
    ["a fraction of a replication", { ...body(), statistics: { replications: 1.5, confidence_level: 0.9 } },
      "Invalid paired comparison replications"],
    ["no statistics", { ...body(), statistics: null }, "Invalid paired comparison replications"],
    ["a confidence level of 0%", { ...body(), statistics: { replications: 4, confidence_level: 0 } },
      "Invalid paired comparison confidence level"],
    ["a confidence level of 100%", { ...body(), statistics: { replications: 4, confidence_level: 1 } },
      "Invalid paired comparison confidence level"],
    ["a strategy with no bucket list", { ...body(), holding: {} }, "Invalid holding buckets"],
    ["a holding mean above its range", body([bucket(0, 211, [190, 210])]), "Invalid holding bucket"],
    ["a no-holding mean below its range", body(good, [bucket(0, 224, [225, 255])]), "Invalid no-holding bucket"],
    ["a range with one end", body([bucket(0, 200, [190])]), "Invalid holding bucket"],
    ["range ends sent as text", body([bucket(0, 200, ["190", "210"])]), "Invalid holding bucket"],
    ["a range left out", body([bucket(0, 200, undefined)]), "Invalid holding bucket"],
    ["a mean that is not a number", body([bucket(0, Number.NaN, null)]), "Invalid holding bucket"],
    ["a bucket off the 5-minute grid", body([bucket(100, 200, null)]), "Invalid holding bucket"],
    ["a bucket before the run starts", body([bucket(-300, 200, null)]), "Invalid holding bucket"],
    ["a bucket with no runs", body([{ ...good[0], replications_used: 0 }]), "Invalid holding bucket"],
    ["a bucket without its run count", body([{ ...good[0], replications_used: undefined }]),
      "Invalid holding bucket"],
    ["no average although runs were used", body([bucket(0, null, null)]), "Invalid holding bucket"],
    ["an average although no run was used", body([nobodyLeft(0, { mean_s: 200 })]), "Invalid holding bucket"],
    ["a range without an average", body([nobodyLeft(0, { confidence_interval_s: [190, 210] })]),
      "Invalid holding bucket"],
    ["no average and nobody left out", body([nobodyLeft(0, { left_out_passengers: 0 })]),
      "Invalid holding bucket"],
    ["capped passengers without an average", body([nobodyLeft(0, { capped_passengers: 1 })]),
      "Invalid holding bucket"],
    ["no capped count", body([bucket(0, 200, null, { capped_passengers: undefined })]), "Invalid holding bucket"],
    ["a negative left out count", body([bucket(0, 200, null, { left_out_passengers: -1 })]),
      "Invalid holding bucket"],
    ["part of a passenger", body([bucket(0, 200, null, { left_out_passengers: 1.5 })]), "Invalid holding bucket"],
    ["no passenger count", body([bucket(0, 200, null, { passengers: undefined })]), "Invalid holding bucket"],
    ["a fraction of a passenger count", body([bucket(0, 200, null, { passengers: 20.5 })]), "Invalid holding bucket"],
    // 15 + 6 = 21 of 20 passengers
    ["more passengers cut short than there are",
      body([bucket(0, 200, null, { capped_passengers: 15, left_out_passengers: 6 })]), "Invalid holding bucket"],
    ["an average although everyone was left out", body([bucket(0, 200, null, { left_out_passengers: 20 })]),
      "Invalid holding bucket"],
    ["no average although someone left", body([nobodyLeft(0, { passengers: 6 })]), "Invalid holding bucket"],
    ["strategies with different passenger counts", body(good, [bucket(0, 240, null, { passengers: 21 })]),
      "Paired comparison strategies have different buckets"],
    // Each side fits in 20 passengers, but 11 + 10 = 21 does not
    ["more passengers capped by the two strategies than there are",
      body([bucket(0, 200, null, { capped_passengers: 11 })], [bucket(0, 240, null, { capped_passengers: 10 })]),
      "Paired comparison strategies have different buckets"],
    ["strategies that left out different passengers", body(good, [bucket(0, 240, null, { left_out_passengers: 1 })]),
      "Paired comparison strategies have different buckets"],
    ["strategies that used different runs", body(good, [bucket(0, 240, null, { replications_used: 3 })]),
      "Paired comparison strategies have different buckets"],
    ["the same bucket twice", body([...good, ...good], [...good, ...good]), "Invalid holding bucket order"],
    ["strategies with different buckets", body(good, [bucket(300, 240, null)]),
      "Paired comparison strategies have different buckets"],
    ["one strategy with an extra bucket", body(good, [...good, bucket(300, 240, null)]),
      "Paired comparison strategies have different buckets"],
  ])("rejects %s", (_name, payload, message) => {
    expect(() => parsePairedComparison(payload, CONNECTION)).toThrow(new TypeError(message));
  });
});

// A checked comparison of the given buckets
const comparisonOf = (holding: StrategyBucket[], noHolding: StrategyBucket[]): PairedComparison => ({
  holdingStrategy: "connection_protection", replications: 4, confidenceLevel: 0.9, holding, noHolding,
  difference: null,
});

describe("averagedSeries", () => {
  const at = (start_s: number, mean_s: number, capped = 0, left_out = 0): StrategyBucket =>
    ({ start_s, runs_used: 3, mean_s, range_s: [mean_s - 10, mean_s + 10], capped, left_out, passengers: 20 });

  it("puts both strategies' mean, range and counts on one point per bucket", () => {
    expect(averagedSeries(comparisonOf([at(0, 200, 1, 7)], [at(0, 240, 2, 7)]), 300)).toStrictEqual([{
      time_s: 0, end_s: 300, runs_used: 3,
      holding_mean_s: 200, holding_range_s: [190, 210],
      no_holding_mean_s: 240, no_holding_range_s: [230, 250],
      holding_capped: 1, no_holding_capped: 2, left_out: 7, passengers: 20,
    }]);
  });

  it("keeps the count of a bucket where nobody left, with a gap in the lines", () => {
    const empty: StrategyBucket = {
      start_s: 0, runs_used: 0, mean_s: null, range_s: null, capped: 0, left_out: 5, passengers: 5,
    };

    expect(averagedSeries(comparisonOf([empty], [empty]), 300)).toMatchObject([
      { runs_used: 0, holding_mean_s: null, no_holding_mean_s: null, left_out: 5 },
    ]);
  });

  it("leaves a gap for a bucket the API did not send", () => {
    // No bucket from 300 s to 600 s
    const points = averagedSeries(
      comparisonOf([at(0, 200), at(600, 180)], [at(0, 240), at(600, 210)]), 900,
    );

    expect(points.map((point) => point.time_s)).toStrictEqual([0, 300, 600]);
    expect(points.map((point) => point.holding_mean_s)).toStrictEqual([200, null, 180]);
    expect(points[1]).toMatchObject({
      runs_used: 0,
      holding_range_s: null, no_holding_mean_s: null, no_holding_range_s: null,
      holding_capped: 0, no_holding_capped: 0, left_out: 0, passengers: 0,
    });
  });

  it("plots a mean of zero instead of leaving a gap", () => {
    const [point] = averagedSeries(comparisonOf([at(0, 0)], [at(0, 0)]), 300);

    expect([point.holding_mean_s, point.no_holding_mean_s]).toStrictEqual([0, 0]);
  });

  it("keeps the last bucket of the hour and drops one that starts at the run end", () => {
    const buckets = [at(3300, 160), at(3600, 0)];
    const points = averagedSeries(comparisonOf(buckets, buckets), 3600);

    expect(points).toHaveLength(12);
    expect(points.at(-1)).toMatchObject({ time_s: 3300, end_s: 3600, holding_mean_s: 160 });
  });

  it("ends a shorter last bucket at the run end", () => {
    // 400 s is one full bucket and 100 s of a second one
    expect(averagedSeries(comparisonOf([], []), 400).map((point) => point.end_s)).toStrictEqual([300, 400]);
  });

  it.each([0, -1, Number.NaN])("gives no points for a run length of %s", (duration_s) => {
    expect(averagedSeries(comparisonOf([at(0, 200)], [at(0, 240)]), duration_s)).toStrictEqual([]);
  });
});

describe("isCutShort", () => {
  // [left out, capped with holding, capped without holding] of 60 passengers; 5% is 3
  it.each([
    ["nobody is cut short", [0, 0, 0], 60, false],
    ["just under 5% is", [2, 0, 0], 60, false],
    ["exactly 5% is", [3, 0, 0], 60, true],
    ["the three counts only reach 5% together", [1, 1, 1], 60, true],
    ["everyone is", [60, 0, 0], 60, true],
    ["the bucket is empty", [0, 0, 0], 0, false],
  ] as const)("when %s", (_name, [left_out, holding_capped, no_holding_capped], passengers, expected) => {
    const [empty] = averagedSeries(comparisonOf([], []), 300);
    expect(isCutShort({ ...empty, left_out, holding_capped, no_holding_capped, passengers })).toBe(expected);
  });
});

describe("holdingChangedNothing", () => {
  const same = [bucket(0, 200, [190, 210]), bucket(300, 180, null)];
  it.each([
    ["every bucket is the same", same, same, true],
    ["one average differs", same, [same[0], bucket(300, 181, null)], false],
    // The averages can agree while single runs do not
    ["only a range differs", same, [bucket(0, 200, [189, 211]), same[1]], false],
    ["there are no buckets to compare", [], [], false],
    ["nobody left in any bucket", [nobodyLeft(0)], [nobodyLeft(0)], false],
    ["nobody left in only one of them", [...same, nobodyLeft(600)], [...same, nobodyLeft(600)], true],
  ])("when %s", (_name, holding, noHolding, expected) => {
    expect(holdingChangedNothing(parsePairedComparison(body(holding, noHolding), CONNECTION))).toBe(expected);
  });
});

describe("runPairedComparison", () => {
  it("posts the run settings plus the replication count, and nothing else", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, body()));
    const settings = { ...DEFAULT_RUN_SETTINGS, transfer_volume: 80 };

    const result = await runPairedComparison(CONNECTION, settings, { baseUrl, fetchImpl });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://api.test/simulation/paired-comparison");
    // No confidence level, so the API's default applies
    expect(JSON.parse(init.body as string)).toStrictEqual({
      ...buildRunRequest(CONNECTION, settings), replications: 10,
    });
    expect(result.holding[0].mean_s).toBe(200);
  });

  it("explains a failure like the other simulation requests", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(503, { detail: "busy" }));

    await expect(runPairedComparison(CONNECTION, DEFAULT_RUN_SETTINGS, { baseUrl, fetchImpl }))
      .rejects.toThrow(new SimulationRunError(
        "The simulator is busy with other runs. Try again in a moment.", 503,
      ));
  });
});
