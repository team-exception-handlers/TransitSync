// AI contribution: 50% or more AI-generated
/**
 * Global, read-only guide for US-11.1 (#473).
 *
 * It opens as a native dialog without navigating or changing run settings,
 * playback, the connection or the active screen. Closing returns to the prior
 * application state unchanged.
 */
import { useEffect } from "react";

interface HowItWorksProps {
  open: boolean;
  onClose: () => void;
}

/** Explain the simulation, result labels and the tool's limits. */
export function HowItWorks({ open, onClose }: Readonly<HowItWorksProps>) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <dialog className="how-it-works" open aria-labelledby="how-it-works-title">
      <div className="how-it-works-header">
        <h2 id="how-it-works-title">How it works</h2>
        <button type="button" className="playback-button" onClick={onClose}>Close</button>
      </div>
      <section>
        <h3>What the tool does</h3>
        <p>TransitSync compares whether holding a train helps transferring passengers make a connection. A strategy weighs gains for transfers against delay for passengers already onboard.</p>
      </section>
      <section>
        <h3>How a hold is decided</h3>
        <p>The strategy reads transfer demand, walking time, train gaps and the hold limit. If a hold appears worthwhile, the simulator applies it only when safety rules allow it.</p>
      </section>
      <section>
        <h3>How to read the results</h3>
        <p>Playback shows passenger and train movement over time. Comparison views show the holding and no-holding outcomes. Confidence labels describe how strongly the run supports its result; uncertain or inconsistent runs should be treated cautiously.</p>
      </section>
      <section>
        <h3>What it does not model</h3>
        <ul>
          <li>Real-time train signalling or live control</li>
          <li>Buses or connections outside the three supported interchanges</li>
          <li>Exact passenger behaviour in every real station</li>
          <li>Deployment-ready operations: the displayed hold limits are illustrative, not operating rules for Montreal transit</li>
        </ul>
      </section>
    </dialog>
  );
}
