// AI contribution: 50% or more AI-generated
/** Front end to API: the sensitivity store's request, reuse, failures and cancellation. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSensitivityStore } from "../../src/store/use-sensitivity-store";
import { sensitivityResponse } from "../fixtures/sensitivity-response";

vi.mock("../../src/lib/simulation-api", () => ({
  configuredApiUrl: () => "https://api.example.test",
}));

beforeEach(() => {
  useSensitivityStore.setState({ connectionId: null, data: null, error: null });
});
afterEach(() => vi.unstubAllGlobals());

it("requests the connection's sweep once and reuses it", async () => {
  const fetchMock = vi.fn().mockResolvedValue(Response.json(sensitivityResponse()));
  vi.stubGlobal("fetch", fetchMock);
  const signal = new AbortController().signal;
  await useSensitivityStore.getState().load("mcgill", signal);
  await useSensitivityStore.getState().load("mcgill", signal);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith(
    "https://api.example.test/simulation/sensitivity/mcgill", { signal },
  );
  expect(useSensitivityStore.getState().data?.parameters).toHaveLength(2);
});

it("shows a plain message when the API answers 404", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
    Response.json({ detail: "Unknown connection" }, { status: 404 }),
  ));
  await useSensitivityStore.getState().load("mcgill", new AbortController().signal);
  const state = useSensitivityStore.getState();
  expect(state.data).toBeNull();
  expect(state.error).toBe("Could not load the sensitivity results. Try again in a minute.");
});

it("does not publish a request that was cancelled", async () => {
  const controller = new AbortController();
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => {
    controller.abort();
    return Response.json(sensitivityResponse());
  }));
  await useSensitivityStore.getState().load("mcgill", controller.signal);
  expect(useSensitivityStore.getState()).toMatchObject({ data: null, error: null });
});
