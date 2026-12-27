// AI contribution: 50% or more AI-generated
// Request and response check of the max hold recommendation (US-12.1, #476)
import { describe, expect, it, vi } from "vitest";

import {
  parseMaxHoldRecommendation,
  requestMaxHoldRecommendation,
} from "../../src/lib/max-hold-recommendation";
import { buildRunRequest, DEFAULT_RUN_SETTINGS } from "../../src/lib/run-settings";

const CONNECTION = "mcgill-rem-green";

// Net is time saved minus time lost; 30 s has the best net
const point = (max_hold_time_s: number, net_s: number | null) => ({
  max_hold_time_s, time_saved_s: 600, time_lost_s: net_s === null ? null : 600 - net_s, net_s,
});
const body = (recommended_s: number | null) => ({
  connection_id: CONNECTION, holding_strategy: "connection_protection", seed: 42,
  points: [point(5, 100), point(30, 400), point(60, null)], recommended_s,
});

describe("parseMaxHoldRecommendation", () => {
  it("reads the recommended value with its own net", () => {
    expect(parseMaxHoldRecommendation(body(30)))
      .toStrictEqual({ seed: 42, recommended_s: 30, net_s: 400, recorded: true });
  });

  it("reads no recommendation as such", () => {
    expect(parseMaxHoldRecommendation(body(null)))
      .toStrictEqual({ seed: 42, recommended_s: null, net_s: null, recorded: true });
  });

  it("tells holding not worth it apart from no time lost recorded", () => {
    const unknown = { ...body(null), points: [point(5, null), point(30, null)] };
    expect(parseMaxHoldRecommendation(unknown).recorded).toBe(false);
  });

  it.each([
    ["a value that was not swept", body(45)],
    ["a value with no net", body(60)],
    ["no points", { ...body(30), points: undefined }],
    ["a fractional seed", { ...body(30), seed: 4.2 }],
  ])("refuses %s", (_, value) => {
    expect(() => parseMaxHoldRecommendation(value)).toThrow("Invalid max hold recommendation");
  });
});

describe("requestMaxHoldRecommendation", () => {
  it("posts the run settings and nothing else", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(body(30)), {
      status: 200, headers: { "Content-Type": "application/json" },
    }));

    const result = await requestMaxHoldRecommendation(CONNECTION, DEFAULT_RUN_SETTINGS,
      { baseUrl: "http://api.test", fetchImpl });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://api.test/simulation/max-hold-recommendation");
    expect(JSON.parse(init.body as string)).toStrictEqual(buildRunRequest(CONNECTION, DEFAULT_RUN_SETTINGS));
    expect(result.recommended_s).toBe(30);
  });
});
