// AI contribution: 50% or more AI-generated
/**
 * Mirrors simulator/control/settings.py OperatingRulesConfig (US-2.4, US-2.5,
 * Task 2.5.1, #53, #57, #58). Simulated runs carry these in `operating_rules`
 * and `rules` (lib/run-operating-rules.ts); mock playback uses the fixture.
 */

/** What an operating rule does when its condition is triggered. */
export type RuleAction = "CLAMP" | "REFUSE";

/** Rule names recognized by OperatingRulesConfig.rule_action_map. */
export type RuleName =
  | "max_hold_exceeded"
  | "headway_violation"
  | "one_hop_violation";

/** One operating rule as configured for the active scenario. */
export interface OperatingRule {
  name: RuleName;
  action: RuleAction;
  /** Human-readable description of what triggers this rule. */
  description: string;
}

/** One place where a run broke a rule; mirrors api/station_view.py RuleViolationResponse. */
export interface RuleViolation {
  rule: "max_hold_exceeded" | "headway_violation" | "clearance_violation";
  time_s: number;
  /** The held train, or the platform with the short gap or early arrival. */
  subject_id: string;
  message: string;
}

/** The post-run check of a simulated run's event log (#400). */
export interface RuleCheck {
  passed: boolean;
  violations: RuleViolation[];
}

/** Mirrors OperatingRulesConfig.to_dict() exactly: field names and shape. */
export interface OperatingRulesConfig {
  max_hold_time: number;
  min_safe_gap: number;
  /** Seconds a platform stays empty after a departure (#366); absent in older runs. */
  clearance_buffer_s?: number;
  rule_action_map: Record<RuleName, RuleAction>;
}
