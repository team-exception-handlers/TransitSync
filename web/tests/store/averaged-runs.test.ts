// AI contribution: 50% or more AI-generated
// The comparison store averages the pair it shows, and only that pair (US-6.2, #276)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runPairedComparison, type PairedComparison } from "../../src/lib/paired-comparison";
import { DEFAULT_RUN_SETTINGS } from "../../src/lib/run-settings";
import { EMPTY_COMPARISON, useComparisonStore } from "../../src/store/use-comparison-store";
import { COMPARISON_PAIR } from "../fixtures/comparison-pair";

vi.mock("../../src/lib/paired-comparison", async (original) => ({
  ...await original<object>(), runPairedComparison: vi.fn(),
}));

const CONNECTION = "mcgill-rem-green";
const OTHER_SETTINGS = { ...DEFAULT_RUN_SETTINGS, transfer_volume: 80 };
const AVERAGED: PairedComparison = {
  holdingStrategy: "connection_protection", replications: 4, confidenceLevel: 0.9, holding: [], noHolding: [],
  difference: null,
};

const request = vi.mocked(runPairedComparison);
const state = () => useComparisonStore.getState();
const loadPair = (settings = DEFAULT_RUN_SETTINGS) =>
  state().loadComparison(CONNECTION, settings, async () => COMPARISON_PAIR);

// Make the next request settle only when the test says so
function deferRequest() {
  let resolve!: (value: PairedComparison) => void;
  let reject!: (error: unknown) => void;
  request.mockReturnValueOnce(new Promise((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  }));
  return { resolve, reject };
}

beforeEach(async () => {
  vi.stubEnv("VITE_API_URL", "http://api.test");
  request.mockReset();
  useComparisonStore.setState(EMPTY_COMPARISON);
  await loadPair(OTHER_SETTINGS);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("runAveraged", () => {
  it("averages the pair on screen with that pair's own settings", async () => {
    const settle = deferRequest();
    const done = state().runAveraged();

    expect(request).toHaveBeenCalledExactlyOnceWith(CONNECTION, OTHER_SETTINGS, { baseUrl: "http://api.test" });
    expect(state().averaged).toStrictEqual({ status: "loading" });
    settle.resolve(AVERAGED);
    await done;
    expect(state().averaged).toStrictEqual({ status: "ready", comparison: AVERAGED });
  });

  it("clears the result but keeps the averaged chart open when a new pair loads", async () => {
    request.mockResolvedValueOnce(AVERAGED);
    state().showChart("averaged");
    await state().runAveraged();
    await loadPair();

    expect(state()).toMatchObject({ chartView: "averaged", averaged: { status: "idle" } });
  });

  it.each(["answers", "fails"])("ignores an old pair's request that %s late", async (outcome) => {
    const settle = deferRequest();
    const done = state().runAveraged();
    await loadPair();
    if (outcome === "answers") settle.resolve(AVERAGED);
    else settle.reject(new Error("late"));
    await done;

    expect(state().averaged).toStrictEqual({ status: "idle" });
  });

  it("ignores an earlier request after the user leaves the pair and averages it again", async () => {
    const settle = deferRequest();
    const earlier = state().runAveraged();
    await loadPair();
    await loadPair(OTHER_SETTINGS);
    request.mockResolvedValueOnce(AVERAGED);
    await state().runAveraged();

    settle.reject(new Error("timed out"));
    await earlier;

    expect(state().averaged).toStrictEqual({ status: "ready", comparison: AVERAGED });
  });

  it("asks for nothing before a pair is loaded", async () => {
    useComparisonStore.setState(EMPTY_COMPARISON);
    await state().runAveraged();

    expect(request).not.toHaveBeenCalled();
  });
});
