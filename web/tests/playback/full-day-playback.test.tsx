// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
/**
 * Full-day output in playback (US-8.1, #451). The fixture is the mock run
 * stretched to 05:30 to 02:00 (73800 s), with a copy of every passenger
 * 70000 s later, so the late copies walk at 01:06 the next morning.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PlaybackTimeline } from "../../src/components/playback-timeline";
import { stationViewData } from "../../src/data/station-view-data";
import { getNetworkSnapshot, tracksNear } from "../../src/lib/get-network-snapshot";
import { startPlaybackClock } from "../../src/lib/playback-clock";
import { usePlaybackStore } from "../../src/store/use-playback-store";
import type { StationViewData } from "../../src/types/station-view";

const LATE_S = 70000;

function fullDayRun(): StationViewData {
  const run = structuredClone(stationViewData);
  const late = run.passenger_tracks.map((track) => ({
    ...track,
    passenger_id: `late-${track.passenger_id}`,
    group_id: `late-${track.group_id}`,
    samples: track.samples.map((sample) => ({ ...sample, time_s: sample.time_s + LATE_S })),
  }));
  return { ...run, start_clock_s: 19800, duration_s: 73800,
    passenger_tracks: [...run.passenger_tracks, ...late] };
}

const state = () => usePlaybackStore.getState();

describe("full-day playback", () => {
  let now = 0;
  const frames = new Map<number, FrameRequestCallback>();
  let stop: () => void;
  const frameAt = (timestamp: number) => {
    now = timestamp;
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(now));
  };

  beforeEach(() => {
    now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    let nextId = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++nextId, callback);
      return nextId;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    state().loadData(fullDayRun());
    stop = startPlaybackClock();
  });
  afterEach(() => {
    stop();
    frames.clear();
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shows the whole day on the timeline, 05:30 to 02:00", () => {
    render(<PlaybackTimeline />);
    const slider = screen.getByRole("slider", { name: "Seek simulation time" }) as HTMLInputElement;

    expect(slider.max).toBe("73800");
    expect(screen.getByText("05:30:00")).toBeDefined();
    expect(screen.getByText("02:00:00")).toBeDefined();
    // 0, 25, 50, 75 and 100% of 20.5 hours
    for (const label of ["05:30", "10:37", "15:45", "20:52", "02:00"]) {
      expect(screen.getByText(label)).toBeDefined();
    }
  });

  it("places late passengers exactly where the early ones were 70000 s before", () => {
    const run = state().data!;
    const early = getNetworkSnapshot(run, 115).passengers;
    const late = getNetworkSnapshot(run, LATE_S + 115).passengers;

    expect(early.length).toBeGreaterThan(0);
    expect(late.map((p) => [p.passenger_id, p.position])).toStrictEqual(
      early.map((p) => [`late-${p.passenger_id}`, p.position]));
  });

  it("checks only the tracks of the current 5-minute window late in the day", () => {
    const run = state().data!;
    const near = tracksNear(run, LATE_S + 115);

    expect(near.length).toBeGreaterThan(0);
    expect(near.length).toBeLessThan(run.passenger_tracks.length);
    expect(near.every((track) => track.passenger_id.startsWith("late-"))).toBe(true);
    // Midday has no passengers in this fixture, so nothing is checked there
    expect(tracksNear(run, 40000)).toStrictEqual([]);
  });

  it("plays, changes speed, rewinds and pauses late in the day", () => {
    state().seek(LATE_S + 100);
    state().setSpeed(10);
    state().play();
    frameAt(1000);
    expect(state().currentTime_s).toBe(LATE_S + 110);

    state().rewind30();
    expect(state().currentTime_s).toBe(LATE_S + 80);
    expect(state().isPlaying).toBe(true);

    state().pause();
    frameAt(5000);
    expect(state().currentTime_s).toBe(LATE_S + 80);
  });

  it("jumps from late at night straight back to the morning and back again", () => {
    // A fresh copy has empty caches, so it shows what a jump must look like
    const fresh = fullDayRun();
    state().seek(LATE_S + 115);
    state().play();
    frameAt(1000);
    expect(state().snapshot()).toStrictEqual(getNetworkSnapshot(fresh, LATE_S + 116));

    state().seek(115);
    const morning = state().snapshot()!;
    expect(morning).toStrictEqual(getNetworkSnapshot(fresh, 115));
    expect(morning.passengers.length).toBeGreaterThan(0);
    expect(morning.passengers.some((p) => p.passenger_id.startsWith("late-"))).toBe(false);
    expect(state().isPlaying).toBe(true);

    frameAt(2000);
    expect(state().currentTime_s).toBe(116);
    state().seek(LATE_S + 115);
    expect(state().snapshot()).toStrictEqual(getNetworkSnapshot(fresh, LATE_S + 115));
  });

  it("stops at 02:00 and rewinds from the end of the day", () => {
    state().seek(80000);
    expect(state().currentTime_s).toBe(73800);
    state().play();
    expect(state().isPlaying).toBe(false);

    state().rewind30();
    expect(state().currentTime_s).toBe(73770);
  });
});
