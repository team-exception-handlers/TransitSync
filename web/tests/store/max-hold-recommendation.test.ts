// AI contribution: 50% or more AI-generated
// The comparison store recommends a max hold for the pair it shows, and only that pair (#476)
import { beforeEach, afterEach, expect, it, vi } from "vitest";

import { requestMaxHoldRecommendation } from "../../src/lib/max-hold-recommendation";
import { DEFAULT_RUN_SETTINGS } from "../../src/lib/run-settings";
import { EMPTY_COMPARISON, useComparisonStore } from "../../src/store/use-comparison-store";
import { COMPARISON_PAIR } from "../fixtures/comparison-pair";

vi.mock("../../src/lib/max-hold-recommendation", async (original) => ({
  ...await original<object>(), requestMaxHoldRecommendation: vi.fn(),
}));

const CONNECTION = "mcgill-rem-green";
const SETTINGS = { ...DEFAULT_RUN_SETTINGS, transfer_volume: 80 };
const RESULT = { seed: 42, recommended_s: 30, net_s: 400, recorded: true };

const request = vi.mocked(requestMaxHoldRecommendation);
const state = () => useComparisonStore.getState();
const loadPair = (settings = SETTINGS) =>
  state().loadComparison(CONNECTION, settings, async () => COMPARISON_PAIR);

beforeEach(async () => {
  vi.stubEnv("VITE_API_URL", "http://api.test");
  request.mockReset();
  useComparisonStore.setState(EMPTY_COMPARISON);
  await loadPair();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

it("recommends for the pair on screen with that pair's own settings", async () => {
  request.mockResolvedValueOnce(RESULT);
  const done = state().recommendMaxHold();

  expect(request).toHaveBeenCalledExactlyOnceWith(CONNECTION, SETTINGS, { baseUrl: "http://api.test" });
  expect(state().recommendation).toStrictEqual({ status: "loading" });
  await done;
  expect(state().recommendation).toStrictEqual({ status: "ready", result: RESULT });
});

it("reports a failure so the board can offer to try again", async () => {
  request.mockRejectedValueOnce(new Error("The simulator is busy"));
  await state().recommendMaxHold();

  expect(state().recommendation).toStrictEqual({ status: "error", error: "The simulator is busy" });
});

it("drops an old pair's late answer and clears the result for a new pair", async () => {
  let resolve!: (value: typeof RESULT) => void;
  request.mockReturnValueOnce(new Promise((onResolve) => { resolve = onResolve; }));
  const done = state().recommendMaxHold();
  await loadPair(DEFAULT_RUN_SETTINGS);
  resolve(RESULT);
  await done;

  expect(state().recommendation).toStrictEqual({ status: "idle" });
});
