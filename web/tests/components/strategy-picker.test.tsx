// AI contribution: 50% or more AI-generated
// @vitest-environment jsdom
// Strategy radio cards shared by Scenario setup and Compare (#277)
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StrategyPicker } from "../../src/components/strategy-picker";
import { STRATEGY_OPTIONS } from "../../src/lib/run-settings";

const radio = (name: RegExp) => screen.getByRole<HTMLInputElement>("radio", { name });
const radios = () => screen.getAllByRole<HTMLInputElement>("radio");
const values = (inputs: HTMLInputElement[]) => inputs.map((input) => input.value);
const checkedValues = () => values(radios().filter((input) => input.checked));

afterEach(cleanup);

describe("StrategyPicker", () => {
  it("shows only the options it is given, in their order, with the selected one checked", () => {
    const options = STRATEGY_OPTIONS.filter((option) => option.name !== "no_control").reverse();
    render(<StrategyPicker options={options} selected="adaptive" onChange={vi.fn()} />);

    expect(values(radios())).toEqual([
      "adaptive", "rolling_horizon", "connection_protection", "headway_regulation", "schedule_based",
    ]);
    expect(checkedValues()).toEqual(["adaptive"]);
  });

  it("reports a pick but leaves the selection to its owner", () => {
    const onChange = vi.fn();
    render(<StrategyPicker options={STRATEGY_OPTIONS} selected="adaptive" onChange={onChange} />);
    fireEvent.click(radio(/^Headway regulation/));

    expect(onChange).toHaveBeenCalledExactlyOnceWith("headway_regulation");
    expect(checkedValues()).toEqual(["adaptive"]);
  });

  it("turns off only the unavailable strategy", () => {
    const onChange = vi.fn();
    render(<StrategyPicker options={STRATEGY_OPTIONS} selected="adaptive" onChange={onChange}
      unavailable={{ rolling_horizon: "Takes too long to compare." }} />);
    // Like a real click, click() does nothing on a disabled input; fireEvent would get through
    act(() => radio(/^Coordinated/).click());

    expect(onChange).not.toHaveBeenCalled();
    expect(values(radios().filter((input) => input.disabled))).toEqual(["rolling_horizon"]);
  });

  it("says why a strategy is unavailable in its card's label, so it is read out too", () => {
    render(<StrategyPicker options={STRATEGY_OPTIONS} selected="adaptive" onChange={vi.fn()}
      unavailable={{ rolling_horizon: "Takes too long to compare." }} />);

    expect(values(screen.getAllByRole("radio", { name: /Takes too long to compare\.$/ })))
      .toEqual(["rolling_horizon"]);
  });

  it("keeps two pickers on one page independent", () => {
    render(
      <>
        <StrategyPicker options={STRATEGY_OPTIONS} selected="adaptive" onChange={vi.fn()} />
        <StrategyPicker options={STRATEGY_OPTIONS} selected="no_control" onChange={vi.fn()} />
      </>,
    );

    expect(checkedValues()).toEqual(["adaptive", "no_control"]);
  });
});
