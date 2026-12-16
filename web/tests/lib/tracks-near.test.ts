// AI contribution: 50% or more AI-generated
/**
 * The 5-minute track index (#451) must never drop a visible passenger. Every
 * track starts and ends on or next to a window boundary (300, 600 and the
 * end of the full day, 73800 s), and every time near a boundary is checked
 * against a plain scan of all tracks.
 */
import { describe, expect, it } from "vitest";
import { stationViewData } from "../../src/data/station-view-data";
import { getNetworkSnapshot, tracksNear } from "../../src/lib/get-network-snapshot";
import type { PassengerTrack, StationViewData } from "../../src/types/station-view";

const DAY_S = 73800;
const EDGES = [0, 299, 300, 301, 599, 600, 601, 73500, 73799, 73800];
const TIMES = [...new Set(EDGES.flatMap((edge) => [edge - 0.5, edge, edge + 0.5]))]
  .filter((time_s) => time_s >= 0 && time_s <= DAY_S);

/** One track per (first sample, last sample, last phase) on the boundaries. */
function boundaryRun(): StationViewData {
  const run = structuredClone(stationViewData);
  const connection_id = run.connections[0].id;
  const position = { x: 0, y: 0 };
  const tracks: PassengerTrack[] = [];
  for (const first of EDGES) {
    for (const last of EDGES.filter((edge) => edge >= first)) {
      for (const phase of ["boarded", "waiting"] as const) {
        const samples = first === last
          ? [{ time_s: first, position, phase }]
          : [{ time_s: first, position, phase: "walking" as const }, { time_s: last, position, phase }];
        tracks.push({ passenger_id: `p-${first}-${last}-${phase}`, group_id: "g", connection_id, samples });
      }
    }
  }
  return { ...run, duration_s: DAY_S, passenger_tracks: tracks };
}

/** On screen: past its first sample and not yet boarded. */
function visibleAt(track: PassengerTrack, time_s: number): boolean {
  const current = track.samples.findLast((sample) => sample.time_s <= time_s);
  return current !== undefined && current.phase !== "boarded";
}

describe("tracksNear", () => {
  const run = boundaryRun();

  it.each(TIMES)("files every passenger visible at %s s in that time's window", (time_s) => {
    const visible = run.passenger_tracks.filter((track) => visibleAt(track, time_s));
    const near = new Set(tracksNear(run, time_s));

    expect(visible.filter((track) => !near.has(track))).toStrictEqual([]);
    expect(getNetworkSnapshot(run, time_s).passengers.map((p) => p.passenger_id))
      .toStrictEqual(visible.map((track) => track.passenger_id).sort((a, b) => a.localeCompare(b)));
  });

  it("keeps a track that never boards in every window up to the end of the day", () => {
    const track = run.passenger_tracks.find((t) => t.passenger_id === "p-300-600-waiting")!;

    expect(tracksNear(run, 299.5)).not.toContain(track);
    for (const time_s of [300, 600, 73799.5, DAY_S]) {
      expect(tracksNear(run, time_s)).toContain(track);
    }
  });
});
