// AI contribution: 50% or more AI-generated
/**
 * What the averaged runs say about holding, in a few words (US-6.2, #278).
 *
 * Every difference is holding minus no holding, the sign of D_r in Mathematical
 * Foundations section 9, so below 0 means less time with holding. Only the
 * average over several runs can support a conclusion; one run cannot.
 */
import type { PairedDifference } from "./paired-comparison";

/**
 * Section 10: there is evidence of a difference only when its confidence range
 * does not include zero.
 */
export function differenceConclusion(difference: PairedDifference | null): string {
  if (difference === null) return "No passengers to compare";
  if (difference.range_s === null) return "Too few runs to tell";
  const [lower_s, upper_s] = difference.range_s;
  if (upper_s < 0) return "Faster with holding";
  if (lower_s > 0) return "Slower with holding";
  // A range of exactly 0 to 0 is certain, unlike one that only contains zero
  if (lower_s === 0 && upper_s === 0) return "No difference in any run";
  return "No clear difference";
}
