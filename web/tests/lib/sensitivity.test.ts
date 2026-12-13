// AI contribution: 50% or more AI-generated
/** Parsing and tornado rows for the sensitivity endpoint (Task 9.1.1). */
import { describe, expect, it } from "vitest";
import {
  parseSensitivityAnalysis,
  tornadoRows,
  undefinedResults,
  type SensitivityAnalysis,
} from "../../src/lib/sensitivity";
import { point, sensitivityResponse } from "../fixtures/sensitivity-response";

const parsed = (body: unknown = sensitivityResponse()): SensitivityAnalysis =>
  parseSensitivityAnalysis(body, "mcgill");

describe("parseSensitivityAnalysis", () => {
  it("keeps every parameter and its classification", () => {
    const data = parsed();
    expect(data.parameters.map((item) => item.parameter))
      .toEqual(["walking_mean_s", "transfer_volume"]);
    expect(data.parameters[1].classification).toBe("estimated");
  });

  it("rejects results for another connection", () => {
    expect(() => parseSensitivityAnalysis(sensitivityResponse(), "bonaventure"))
      .toThrow("do not match");
  });

  it("rejects a rate above 100 percent", () => {
    const body = sensitivityResponse();
    body.parameters[0].high.successful_connection_rate = 100.5;
    expect(() => parsed(body)).toThrow("Invalid sensitivity parameter");
  });

  it("rejects more connections than affected passengers", () => {
    const body = sensitivityResponse();
    body.parameters[0].low.successful_connections = 51;
    expect(() => parsed(body)).toThrow("Invalid sensitivity parameter");
  });

  it("reads an unknown classification as unspecified instead of failing", () => {
    const body = sensitivityResponse();
    body.parameters[0].classification = "guessed";
    expect(parsed(body).parameters[0].classification).toBeNull();
  });
});

describe("tornadoRows", () => {
  it("starts both bars at the default rate, ordered smaller to larger", () => {
    const [walking] = tornadoRows(parsed());
    // Low 110 s: 45/50 = 90%, default 80%, high 130 s: 30/50 = 60%.
    expect(walking.lowRange).toEqual([80, 90]);
    expect(walking.highRange).toEqual([60, 80]);
    expect(walking.label).toBe("Mean walking time");
  });

  it("puts the biggest low-to-high change first even if the API order differs", () => {
    const body = sensitivityResponse();
    body.parameters.reverse();
    // |60 - 90| = 30 points for walking time, |76 - 84| = 8 for transfer volume.
    expect(tornadoRows(parsed(body)).map((row) => row.parameter))
      .toEqual(["walking_mean_s", "transfer_volume"]);
  });

  it("leaves out a parameter whose run had no affected passengers", () => {
    const body = sensitivityResponse();
    body.parameters[1].high = point(80, null);
    body.parameters[1].effect = null as unknown as number;
    const data = parsed(body);
    expect(tornadoRows(data).map((row) => row.parameter)).toEqual(["walking_mean_s"]);
    expect(undefinedResults(data).map((item) => item.parameter)).toEqual(["transfer_volume"]);
  });
});
