// AI contribution: 50% or more AI-generated
import { describe, expect, it } from "vitest";
import { rowsToCsv } from "../../src/lib/csv";

describe("rowsToCsv (#306)", () => {
  it("writes the header from the first row and one line per row", () => {
    expect(rowsToCsv([{ time_s: 0, passenger_count: 4 }, { time_s: 300, passenger_count: 6 }]))
      .toBe("time_s,passenger_count\n0,4\n300,6");
  });

  it("quotes commas and doubles quotes", () => {
    expect(rowsToCsv([{ label: "a,b", note: 'say "hi"' }]))
      .toBe('label,note\n"a,b","say ""hi"""');
  });

  it("puts the seed and replication count before the header, then a blank line", () => {
    expect(rowsToCsv([{ time_s: 0 }], { seed: 42, replication_count: 1 }))
      .toBe("# seed,42\n# replication_count,1\n\ntime_s\n0");
  });

  it("keeps a nested setting in one quoted cell", () => {
    const csv = rowsToCsv([{ time_s: 0 }], {
      run_settings: { strategy: { name: "hold", max_s: 60 } },
    });

    expect(csv.split("\n")[0]).toBe('# run_settings.strategy,"{""name"":""hold"",""max_s"":60}"');
  });

  it("adds no metadata lines or blank line when there is no metadata", () => {
    expect(rowsToCsv([{ time_s: 0 }], {})).toBe("time_s\n0");
  });
});
