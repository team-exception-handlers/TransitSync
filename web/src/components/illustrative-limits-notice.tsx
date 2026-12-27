// AI contribution: 50% or more AI-generated
/**
 * Liability notice asked for by our stakeholder on November 13 (#367): the
 * hold limits and rule checks are illustrations, not STM or REM safety rules.
 * Shown next to the operating rules and the results. The README and the User
 * Consent and License Agreement wiki page use the same wording.
 */

export const ILLUSTRATIVE_LIMITS_TEXT =
  "The hold limits and rule checks are illustrative. They are not calibrated to STM or " +
  "REM safety regulations and must be checked against the real system before any use.";

export function IllustrativeLimitsNotice() {
  // role="note" lets screen readers announce it as an aside to the figures
  return <p className="illustrative-limits-notice" role="note">{ILLUSTRATIVE_LIMITS_TEXT}</p>;
}
