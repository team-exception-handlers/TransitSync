// AI contribution: 50% or more AI-generated
/** runComparison posts the panel's settings and checks both runs (US-4.1, #230). */
import { describe, expect, it, vi } from "vitest";
import { stationViewData } from "../../src/data/station-view-data";
import { DEFAULT_RUN_SETTINGS } from "../../src/lib/run-settings";
import {
  SimulationRunError,
  parseSimulationComparison,
  runComparison,
} from "../../src/lib/simulation-api";
import type { ConnectionDistribution } from "../../src/lib/connection-distribution";
import { MCGILL_SUMMARY } from "../fixtures/simulation-summary";

const CONNECTION = "mcgill-rem-green";

// The Édouard-Montpetit High-flow split, plus two passengers worse off.
const SPLIT = {
  better_off: 45, worse_off: 2, unaffected: 1238, not_compared: 82,
  left_in_one_run: 0, unaffected_threshold_s: 30,
  total_time_saved_s: 11490, total_time_lost_s: 100,
  average_time_saved_s: 255.33, average_time_lost_s: 50,
};
// Nobody in both runs, as when no one transfers
const EMPTY_SPLIT = {
  ...SPLIT, better_off: 0, worse_off: 0, unaffected: 0, total_time_saved_s: 0, total_time_lost_s: 0,
  average_time_saved_s: null, average_time_lost_s: null,
};
const MEANS = { holding_mean_s: 231.5, no_holding_mean_s: 240 };
const baseUrl = "http://api.test";

// The API's comparison body: both sides plus the shared starting conditions.
const BODY = {
  holding: stationViewData,
  no_holding: stationViewData,
  holding_strategy: "connection_protection",
  service_date: "2026-10-05",
  master_seed: 42,
  duration_s: stationViewData.duration_s,
  passenger_split: SPLIT,
  time_to_depart: MEANS,
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Compare with a fake fetch and return the error it throws. */
async function failure(fetchImpl: typeof fetch): Promise<SimulationRunError> {
  const caught: unknown = await runComparison(CONNECTION, DEFAULT_RUN_SETTINGS, { baseUrl, fetchImpl })
    .catch((error: unknown) => error);
  expect(caught).toBeInstanceOf(SimulationRunError);
  return caught as SimulationRunError;
}

describe("runComparison", () => {
  it("posts the settings body to /simulation/comparison and returns both runs", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, BODY));
    const settings = { ...DEFAULT_RUN_SETTINGS, strategy: "connection_protection" as const, max_hold_time: 60 };

    const pair = await runComparison(CONNECTION, settings, { baseUrl, fetchImpl });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://api.test/simulation/comparison");
    expect(init.method).toBe("POST");
    const sent = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(sent).toMatchObject({ connection_id: CONNECTION, strategy: "connection_protection", max_hold_time: 60 });
    expect(pair.holdingStrategy).toBe("connection_protection");
    expect(pair.startingConditions).toEqual({ serviceDate: "2026-10-05", masterSeed: 42, duration_s: 360 });
    expect(pair.holding.connections.map((item) => item.id)).toContain(CONNECTION);
    expect(pair.noHolding.duration_s).toBe(360);
    expect(pair.passengerSplit).toEqual(SPLIT);
    expect(pair.timeToDepart).toEqual(MEANS);
  });

  it("keeps a valid summary and drops only a broken one (US-12.1)", () => {
    expect(parseSimulationComparison({ ...BODY, summary: MCGILL_SUMMARY }, CONNECTION).summary)
      .toEqual(MCGILL_SUMMARY);
    expect(parseSimulationComparison(BODY, CONNECTION).summary).toBeUndefined();
    // 803 - 726 is 77, so a gain of 1 is inconsistent; the runs are still returned.
    const broken = parseSimulationComparison(
      { ...BODY, summary: { ...MCGILL_SUMMARY, connections_gained: 1 } }, CONNECTION,
    );
    expect(broken.summary).toBeUndefined();
    expect(broken.holdingStrategy).toBe("connection_protection");
  });

  it("explains an unknown connection (404)", async () => {
    const error = await failure(vi.fn(async () => jsonResponse(404, { detail: "Unknown connection: x" })));
    expect(error.status).toBe(404);
    expect(error.message).toContain("does not have this connection");
  });

  it("names the rejected field (422)", async () => {
    const detail = [{ loc: ["body", "max_hold_time"], msg: "Input should be less than or equal to 300" }];
    const error = await failure(vi.fn(async () => jsonResponse(422, { detail })));
    expect(error.message).toBe(
      "The simulator rejected these settings (max_hold_time: Input should be less than or equal to 300).");
  });

  it("hides server details on a 500", async () => {
    const error = await failure(vi.fn(async () => jsonResponse(500, { detail: "Simulation comparison failed" })));
    expect(error.message).toContain("failed on the server (HTTP 500)");
  });

  it("rejects a body the Compare screen cannot show", async () => {
    const error = await failure(vi.fn(async () => jsonResponse(200, { ...BODY, master_seed: -1 })));
    expect(error.message).toContain("Invalid comparison master seed");
  });
});

describe("parseSimulationComparison", () => {
  it.each([
    [{ ...BODY, service_date: "05/10/2026" }, "Invalid comparison service date"],
    [{ ...BODY, holding_strategy: "" }, "Invalid comparison holding strategy"],
    [{ ...BODY, duration_s: 0 }, "Invalid comparison duration"],
    [{ ...BODY, duration_s: 3600 }, "Comparison runs do not share one duration"],
    ["not an object", "Comparison response must be an object"],
    [{ ...BODY, passenger_split: undefined }, "Invalid comparison passenger split"],
    [{ ...BODY, passenger_split: { ...SPLIT, better_off: 1.5 } }, "Invalid comparison passenger split"],
    [{ ...BODY, passenger_split: { ...SPLIT, total_time_lost_s: -1 } }, "Invalid comparison passenger split"],
    [{ ...BODY, passenger_split: { ...SPLIT, average_time_saved_s: Number.NaN } },
      "Invalid comparison passenger split"],
    [{ ...BODY, passenger_split: { ...SPLIT, unaffected_threshold_s: undefined } },
      "Invalid comparison passenger split"],
    // Edge: an average for an empty group, or none for a group with people
    [{ ...BODY, passenger_split: { ...SPLIT, better_off: 0, average_time_saved_s: 12 } },
      "Invalid comparison passenger split"],
    [{ ...BODY, passenger_split: { ...SPLIT, average_time_lost_s: null } },
      "Invalid comparison passenger split"],
    [{ ...BODY, time_to_depart: undefined }, "Invalid comparison time to depart"],
    [{ ...BODY, time_to_depart: { ...MEANS, holding_mean_s: "231.5" } }, "Invalid comparison time to depart"],
    [{ ...BODY, time_to_depart: { ...MEANS, no_holding_mean_s: null } }, "Invalid comparison time to depart"],
    // Edge: no averages although people were compared, or averages of nobody
    [{ ...BODY, time_to_depart: null }, "Invalid comparison time to depart"],
    [{ ...BODY, passenger_split: EMPTY_SPLIT }, "Invalid comparison time to depart"],
  ])("rejects %#", (body, message) => {
    expect(() => parseSimulationComparison(body, CONNECTION)).toThrow(message);
  });

  it("accepts no averages when nobody was compared", () => {
    const body = { ...BODY, passenger_split: EMPTY_SPLIT, time_to_depart: null };

    expect(parseSimulationComparison(body, CONNECTION).timeToDepart).toBeNull();
  });

  it("rejects a side that is missing the requested connection", () => {
    expect(() => parseSimulationComparison(BODY, "edouard_montpetit-rem-blue"))
      .toThrow("Run does not contain connection: edouard_montpetit-rem-blue");
  });
});

/** A compact valid distribution; algorithm correctness has separate tests. */
function histogram(): ConnectionDistribution {
  return {
    bins: [{ lower_s: 0, upper_s: 600, count: 1 }],
    observed_count: 1, incomplete_count: 0, overflow_count: 0,
    median_s: 60, p95_s: 60,
  };
}

it("parses distributions from the paired response", () => {
  const holding = histogram();
  const noHolding = histogram();
  const pair = parseSimulationComparison({
    ...BODY,
    holding: { ...BODY.holding, run_id: "a".repeat(64) },
    no_holding: { ...BODY.no_holding, run_id: "b".repeat(64) },
    distributions: { holding, no_holding: noHolding },
  }, CONNECTION);

  expect(pair.distributions).toEqual({ holding, noHolding });
});

it("preserves the comparison when valid distributions have different boundaries", () => {
  const holding = histogram();
  const noHolding = histogram();
  noHolding.bins[0].upper_s = 900;
  const body = {
    ...BODY,
    holding: { ...BODY.holding, run_id: "a".repeat(64) },
    no_holding: { ...BODY.no_holding, run_id: "b".repeat(64) },
    distributions: { holding, no_holding: noHolding },
  };

  const pair = parseSimulationComparison(body, CONNECTION);

  expect(pair.distributions).toEqual({ holding, noHolding });
  expect(pair.passengerSplit).toEqual(SPLIT);
  expect(pair.holding.run_id).toBe("a".repeat(64));
  expect(pair.noHolding.run_id).toBe("b".repeat(64));
});
