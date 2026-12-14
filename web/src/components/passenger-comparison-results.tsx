// AI contribution: 50% or more AI-generated
/**
 * Show completed paired passenger results on the Compare screen
 * Counts and averages come directly from API's passenger split
 */
import type { PassengerSplit } from "../lib/simulation-api";

interface PassengerComparisonResultsProps {
    split: PassengerSplit;
}

/**
 * Format an average in seconds, preserving zero as a valid value.
 * Null means group is empty
 */
function averageSeconds(value: number | null): string {
    return value == null ? "-" : `${value.toFixed(1)} s`
}

/**
 * Compare selected holding strategy against no holding.
 * Average gains and losses are positive magnitudes, in seconds.
 */
export function PassengerComparisonResults({
    split,
}: Readonly<PassengerComparisonResultsProps>) {
    return (
        <section className="panel passenger-comparison-results">
            <table>
                <caption> Passenger comparison results</caption>
                <thead>
                    <tr>
                        <th scope="col">Passenger group</th>
                        <th scope="col">Passengers</th>
                        <th scope="col">Average time change</th>
                    </tr>
                </thead>
                <tbody>
                    {/* Each average describes only the passengers in its own group */}
                    <tr>
                        <th scope="row">Better off</th>
                        <td>{split.better_off}</td>
                        <td>{averageSeconds(split.average_time_saved_s)} gained</td>
                    </tr>
                    <tr>
                        <th scope="row">Worse off</th>
                        <td>{split.worse_off}</td>
                        <td>{averageSeconds(split.average_time_lost_s)} lost</td>
                    </tr>
                    <tr>
                        <th scope="row">Unaffected</th>
                        <td>{split.unaffected}</td>
                        <td>-</td>
                    </tr>
                </tbody>
            </table>

            {/* Explain the classification and incomplete results beside the table.*/}
            <p className="comparison-note">
                Completed results: selected holding strategy compared with no holding.
                Changes of {split.unaffected_threshold_s} s or less in either direction
                count as unaffected. Averages use seconds; - means not applicable.
            </p>
            <p className="comparison-note">
                Not compared: {split.not_compared} passengers.
                Left in only one run: {split.left_in_one_run} passengers;
                their time changes use the run end as the other departure time 
                and represent lower bounds.
            </p>
        </section>
    )
}