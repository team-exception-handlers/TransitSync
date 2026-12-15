// AI contribution: 50% or more AI-generated
// Legend shared by both Compare charts (US-6.2): one entry per strategy, as its line is
// drawn. Plain HTML outside the SVG, so screen readers can read it
import type { ReactNode } from "react";

import type { ChartSeries } from "./comparison-chart-series";

interface ComparisonLegendProps {
  series: readonly ChartSeries[];
  // Extra list items after the strategies
  children?: ReactNode;
}

export function ComparisonLegend({ series, children }: Readonly<ComparisonLegendProps>) {
  return (
    <ul className="comparison-legend" aria-label="Strategies">
      {series.map((line) => (
        <li key={line.delayKey}>
          {/* The swatch only repeats the line's look; the text is what is read out */}
          <span
            className="comparison-legend-swatch"
            data-line-style={line.lineStyle}
            style={{ borderColor: line.stroke }}
            aria-hidden="true"
          />
          {line.label}
        </li>
      ))}
      {children}
    </ul>
  );
}
