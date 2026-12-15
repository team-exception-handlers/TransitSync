// AI contribution: 50% or more AI-generated
/**
 * Compare's choice of holding strategy (US-6.2, #277), with the same cards as
 * Scenario setup. The pick stays on this screen: it changes neither the setup
 * draft nor the settings recorded for the station view's run.
 */
import { HOLDING_STRATEGIES, UNAVAILABLE_STRATEGIES } from "../lib/compared-strategy";
import { useRunSettingsStore } from "../store/use-run-settings-store";
import type { StrategyName } from "../types/run-settings";
import { StrategyPicker } from "./strategy-picker";

// `selected` is the strategy being compared, which may be a default rather than a pick
export function HoldingStrategySelector({ selected }: Readonly<{ selected: StrategyName }>) {
  const pickStrategy = useRunSettingsStore((state) => state.pickStrategy);
  return (
    <section className="panel holding-strategy">
      <fieldset className="strategy-list">
        <legend>Holding strategy</legend>
        <StrategyPicker options={HOLDING_STRATEGIES} selected={selected}
          onChange={pickStrategy} unavailable={UNAVAILABLE_STRATEGIES} />
      </fieldset>
      <p className="comparison-note">
        Each strategy is compared with No holding under the same conditions.
      </p>
    </section>
  );
}
