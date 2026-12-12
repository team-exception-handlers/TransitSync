// AI contribution: 50% or more AI-generated
/** Exercise API validation, HTTP failures, and cancellation through the store. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  parseConnectionDistribution,
  useConnectionDistributionStore,
} from "../../src/store/use-connection-distribution-store";

vi.mock("../../src/lib/simulation-api", () => ({
  configuredApiUrl: () => "https://api.example.test",
}));

const FIRST = "a".repeat(64);
const SECOND = "b".repeat(64);

/** Cached results for two completed transfers and one passenger still waiting. */
function payload(runId = FIRST) {
  return {
    run_id: runId,
    passenger_metrics: {
      total_affected_passengers: 3, successful_connections: 1, missed_connections: 2,
      average_transfer_time_s: 20, average_passenger_delay_s: 15,
    },
    connection_time_distribution: {
      bins: Array.from({ length: 20 }, (_, index) => ({
        lower_s: index * 30, upper_s: (index + 1) * 30,
        count: index === 0 ? 2 : 0,
      })),
      observed_count: 2, incomplete_count: 1, overflow_count: 0,
      median_s: 15, p95_s: 25,
    },
  };
}

beforeEach(() => {
  useConnectionDistributionStore.setState({ runId: null, data: null, passengerMetrics: null, error: null });
});
afterEach(() => vi.unstubAllGlobals());

it("loads and publishes the requested cached run", async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json(payload()));
  vi.stubGlobal("fetch", fetchMock);
  const signal = new AbortController().signal;
  await useConnectionDistributionStore.getState().load(FIRST, signal);
  expect(fetchMock).toHaveBeenCalledWith(
    `https://api.example.test/simulation/runs/${FIRST}/results`, { signal },
  );
  expect(useConnectionDistributionStore.getState().data)
    .toEqual(payload().connection_time_distribution);
  expect(useConnectionDistributionStore.getState().passengerMetrics)
    .toEqual(payload().passenger_metrics);
});

it("preserves the histogram when passenger totals are malformed", async () => {
  const body = payload();
  body.passenger_metrics.successful_connections = 0.5;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(body)));
  await useConnectionDistributionStore.getState().load(FIRST, new AbortController().signal);

  expect(useConnectionDistributionStore.getState().passengerMetrics).toBeNull();
  expect(useConnectionDistributionStore.getState().data).toEqual(body.connection_time_distribution);
});

it.each(["wrong run", "wrong boundary", "negative count", "bad total", "bad percentile"])(
  "rejects %s",
  (problem) => {
    const body = payload();
    const data = body.connection_time_distribution;
    if (problem === "wrong run") body.run_id = SECOND;
    if (problem === "wrong boundary") data.bins[0].upper_s = 31;
    if (problem === "negative count") data.bins[0].count = -1;
    if (problem === "bad total") data.observed_count = 3;
    if (problem === "bad percentile") data.p95_s = Infinity;
    expect(() => parseConnectionDistribution(body, FIRST)).toThrow(TypeError);
  },
);

it("explains unavailable results without exposing server details", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 404 })));
  await useConnectionDistributionStore.getState().load(FIRST, new AbortController().signal);
  expect(useConnectionDistributionStore.getState().data).toBeNull();
  expect(useConnectionDistributionStore.getState().error)
    .toBe("Could not load connection times. Run the scenario again.");
});

it("does not publish an aborted response", async () => {
  let resolve!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((done) => { resolve = done; })));
  const controller = new AbortController();
  const pending = useConnectionDistributionStore.getState().load(FIRST, controller.signal);
  controller.abort();
  resolve(Response.json(payload()));
  await pending;
  expect(useConnectionDistributionStore.getState().data).toBeNull();
  expect(useConnectionDistributionStore.getState().error).toBeNull();
});

it("does not let an older run overwrite a newer result", async () => {
  let resolve!: (response: Response) => void;
  const fetchMock = vi.fn()
    .mockImplementationOnce(() => new Promise<Response>((done) => { resolve = done; }))
    .mockResolvedValueOnce(Response.json(payload(SECOND)));
  vi.stubGlobal("fetch", fetchMock);
  const old = useConnectionDistributionStore.getState().load(
    FIRST, new AbortController().signal,
  );
  await useConnectionDistributionStore.getState().load(SECOND, new AbortController().signal);
  resolve(Response.json(payload()));
  await old;
  expect(useConnectionDistributionStore.getState().runId).toBe(SECOND);
  expect(useConnectionDistributionStore.getState().data)
    .toEqual(payload(SECOND).connection_time_distribution);
});

it("accepts a longer contiguous API range", () => {
  const body = payload();
  body.connection_time_distribution.bins = Array.from({ length: 30 }, (_, index) => ({
    lower_s: index * 30,
    upper_s: (index + 1) * 30,
    count: index === 0 ? 2 : 0,
  }));

  expect(parseConnectionDistribution(body, FIRST).bins).toHaveLength(30);
});

it("accepts contiguous bins with unequal widths", () => {
  const body = payload();
  body.connection_time_distribution.bins = [
    { lower_s: 0, upper_s: 60, count: 2 },
    { lower_s: 60, upper_s: 900, count: 0 },
  ];

  expect(parseConnectionDistribution(body, FIRST).bins)
    .toEqual(body.connection_time_distribution.bins);
});

it.each(["empty", "gap", "overlap", "reversed", "non-finite"])(
  "rejects %s bin definitions",
  (problem) => {
    const body = payload();
    const bins = body.connection_time_distribution.bins;
    if (problem === "empty") bins.length = 0;
    if (problem === "gap") bins[1].lower_s = 31;
    if (problem === "overlap") bins[1].lower_s = 29;
    if (problem === "reversed") bins[0].upper_s = 0;
    if (problem === "non-finite") bins[bins.length - 1].upper_s = Infinity;

    expect(() => parseConnectionDistribution(body, FIRST)).toThrow(TypeError);
  },
);

it("reuses successful results when reopening the same run", async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json(payload()));
  vi.stubGlobal("fetch", fetchMock);

  await useConnectionDistributionStore.getState().load(
    FIRST, new AbortController().signal,
  );
  const loaded = useConnectionDistributionStore.getState().data;
  await useConnectionDistributionStore.getState().load(
    FIRST, new AbortController().signal,
  );

  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(useConnectionDistributionStore.getState().data).toBe(loaded);
  expect(useConnectionDistributionStore.getState().error).toBeNull();
});

it("retries the same run after a failed request", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(new Response("", { status: 404 }))
    .mockResolvedValueOnce(Response.json(payload()));
  vi.stubGlobal("fetch", fetchMock);

  await useConnectionDistributionStore.getState().load(
    FIRST, new AbortController().signal,
  );
  await useConnectionDistributionStore.getState().load(
    FIRST, new AbortController().signal,
  );

  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(useConnectionDistributionStore.getState().data)
    .toEqual(payload().connection_time_distribution);
  expect(useConnectionDistributionStore.getState().error).toBeNull();
});
