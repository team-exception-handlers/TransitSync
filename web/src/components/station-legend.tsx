// AI contribution: 50% or more AI-generated
/**
 * Legend under the station map (#378): testers could not tell passengers from
 * trains. Each swatch is a small SVG copy of the shape the canvas draws, in
 * the same colour, so the legend reads the same way as the map, also without
 * colour vision. The note under it says the map is a schematic (#368).
 */
import type { ReactNode } from "react";
import { MARKER_COLORS } from "../lib/station-markers";
import "./station-legend.css";

const { ink, boarding, missed, followed } = MARKER_COLORS;

/** Legend rows in the order a transferring passenger goes through them, then trains. */
const ENTRIES: readonly { label: string; swatch: ReactNode }[] = [
  { label: "Passenger walking", swatch: <circle cx="8" cy="8" r="4" fill={ink} /> },
  {
    label: "Passenger waiting on the platform",
    swatch: <circle cx="8" cy="8" r="4" fill={ink} stroke="#ffffff" strokeWidth="1.5" />,
  },
  {
    label: "Passenger in the queue to board",
    swatch: <rect x="4" y="4" width="8" height="8" fill="none" stroke={ink} strokeWidth="1.5" />,
  },
  { label: "Passenger boarding", swatch: <path d="M8 3 L13 12 L3 12 Z" fill={boarding} /> },
  {
    label: "Passenger who missed the connection",
    swatch: (
      <g fill="none" stroke={missed} strokeWidth="1.5">
        <circle cx="8" cy="8" r="4" />
        <path d="M5 5 L11 11 M5 11 L11 5" />
      </g>
    ),
  },
  {
    label: "Passenger you are following",
    swatch: <circle cx="8" cy="8" r="6" fill="none" stroke={followed} strokeWidth="2" />,
  },
  { label: "Train at the platform", swatch: <rect x="1" y="5" width="14" height="6" fill={ink} /> },
];

export function StationLegend() {
  return (
    <div className="station-legend">
      <ul aria-label="Map legend">
        {ENTRIES.map(({ label, swatch }) => (
          <li key={label}>
            {/* Decorative: the text next to it carries the meaning. */}
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">{swatch}</svg>
            {label}
          </li>
        ))}
      </ul>
      <p className="station-legend-note">
        Schematic, not to scale: the platforms and the transfer corridor show how
        passengers move, not the real station layout.
      </p>
    </div>
  );
}
