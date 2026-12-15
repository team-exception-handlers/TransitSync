// AI contribution: 50% or more AI-generated
/**
 * Colours of the station map's markers. The canvas draws with them and the
 * legend (#378) shows them, so the two cannot drift apart.
 */
export const MARKER_COLORS = {
  /** Walking, waiting and queued passengers, and trains at a platform. */
  ink: "#16191d",
  boarding: "#007b78",
  missed: "#b3261e",
  /** Ring around the passenger being followed (#237). */
  followed: "#1a5fb4",
} as const;
