// AI contribution: 50% or more AI-generated
/**
 * Compare's choice of holding strategy (US-6.2, #277), with the same cards as
 * Scenario setup. The pick stays on this screen: it changes neither the setup
 * draft nor the settings recorded for the station view's run.
 */
import { HOLDING_STRATEGIES, UNAVAILABLE_STRATEGIES } from "../lib/compared-strategy";
import { strategyLabel } from "../lib/run-settings";
import { useRunSettingsStore } from "../store/use-run-settings-store";
import type { StrategyName } from "../types/run-settings";
import { StrategyPicker } from "./strategy-picker";

interface HoldingStrategySelectorProps {
  // The strategy being compared, which may be a default rather than a pick
  selected: StrategyName;
  // The last run's strategy when `selected` had to stand in for it
  replaced: StrategyName | null;
}

export function HoldingStrategySelector({ selected, replaced }: Readonly<HoldingStrategySelectorProps>) {
  const pickStrategy = useRunSettingsStore((state) => state.pickStrategy);
  return (
    <section className="panel holding-strategy">
      <fieldset className="strategy-list">
        <legend>Holding strategy</legend>
        <StrategyPicker options={HOLDING_STRATEGIES} selected={selected}
          onChange={pickStrategy} unavailable={UNAVAILABLE_STRATEGIES} />
      </fieldset>
      {replaced !== null && (
        <p className="comparison-note">
          Your last run used {strategyLabel(replaced)}, which can't be compared here, so this
          shows {strategyLabel(selected)}.
        </p>
      )}
      <p className="comparison-note">
        Each strategy is compared with No holding under the same conditions.
      </p>
    </section>
  );
}
