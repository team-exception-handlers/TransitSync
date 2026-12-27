// AI contribution: 50% or more AI-generated
/**
 * Fixture mirroring simulator/control/settings.py OperatingRulesConfig
 * defaults (US-2.5, Task 2.5.1). Shown only for mock playback; a simulated
 * run brings the rules it used (lib/run-operating-rules.ts).
 */
import type {
  OperatingRule,
  OperatingRulesConfig,
  RuleName,
} from "../types/operating-rules";

export const operatingRulesConfig: OperatingRulesConfig = {
  max_hold_time: 60,
  min_safe_gap: 60,
  clearance_buffer_s: 30,
  rule_action_map: {
    max_hold_exceeded: "CLAMP",
    headway_violation: "REFUSE",
    one_hop_violation: "REFUSE",
  },
};

const RULE_DESCRIPTIONS: Record<RuleName, string> = {
  max_hold_exceeded:
    `Hold would delay departure by more than the maximum hold time of ${operatingRulesConfig.max_hold_time}s`,
  headway_violation:
    `Hold would leave less than the minimum safe gap of ${operatingRulesConfig.min_safe_gap}s between trains`,
  one_hop_violation:
    "Target train for the connection is already system-delayed (one-hop constraint)",
};

export const operatingRules: OperatingRule[] = (
  Object.keys(operatingRulesConfig.rule_action_map) as RuleName[]
).map((name) => ({
  name,
  action: operatingRulesConfig.rule_action_map[name],
  description: RULE_DESCRIPTIONS[name],
}));
