// AI contribution: 50% or more AI-generated
/**
 * Radio cards for choosing one control strategy (US-2.3, US-6.2, #277).
 *
 * It only draws the cards: the caller keeps the selected value and wraps them
 * in a `<fieldset className="strategy-list">` with its own `<legend>`, which
 * names the group and can hold other controls beside the cards.
 */
import { useId } from "react";

import type { StrategyOption } from "../lib/run-settings";
import type { StrategyName } from "../types/run-settings";
import "./run-settings.css";

interface StrategyPickerProps {
  // Strategies to offer, in display order
  options: readonly StrategyOption[];
  selected: StrategyName;
  onChange: (strategy: StrategyName) => void;
  // Why a strategy cannot be picked; its card is turned off and shows the reason
  unavailable?: Readonly<Partial<Record<StrategyName, string>>>;
}

export function StrategyPicker({
  options, selected, onChange, unavailable = {},
}: Readonly<StrategyPickerProps>) {
  // Radios sharing a name exclude each other, so every picker needs its own
  const groupName = useId();
  return options.map(({ name, label, description }) => {
    const reason = unavailable[name];
    return (
      <label key={name} className="strategy-option">
        <input type="radio" name={groupName} value={name} checked={selected === name}
          disabled={reason !== undefined} onChange={() => onChange(name)} />
        {/* Name text sits directly in the span (no <b>) so the label's
            text stays within the depth accessibility checkers read. */}
        <span className="strategy-text">
          {label}
          <small>{description}</small>
          {reason !== undefined && <small>{reason}</small>}
        </span>
      </label>
    );
  });
}
