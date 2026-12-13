// AI contribution: 50% or more AI-generated
/**
 * Deterministic passenger marker sampling for the station canvas.
 *
 * When a connection has more passengers than the canvas can legibly draw,
 * this picks a stable subset instead of drawing every marker. Selection is
 * keyed off a hash of each passenger_id, never array order, index or wall
 * time, so:
 *  - the same input always produces the identical subset (determinism), and
 *  - a passenger entering or leaving the station only ever changes its own
 *    membership plus (at most) one boundary passenger, rather than
 *    reshuffling the whole sample frame to frame.
 *
 * The true passenger count is always returned alongside the sample so the
 * caller can label it, independent of how many markers were actually drawn.
 */
import type { PassengerPosition } from "../types/station-view";

export interface PassengerSampleResult {
    /** Stable subset of passengers to draw a marker for, sorted by passenger_id. */
    sampled: PassengerPosition[];
    /** Total passengers in the input, regardless of how many were sampled. */
    trueCount: number;
}

function byPassengerId(
    a: PassengerPosition,
    b: PassengerPosition,
): number {
    return a.passenger_id.localeCompare(b.passenger_id);
}

/** FNV-1a string hash. Deterministic, no Math.random/Date.now involved. */
function hashPassengerId(id: string): number {
    let hash = 0x811c9dc5;

    for (let index = 0; index < id.length; index += 1) {
        hash ^= id.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
    }

    return hash >>> 0;
}

/**
 * Add the passenger the user is following (#237) when the hash left them
 * out, so selecting someone never makes their marker vanish. This one marker
 * may go over the budget; the caller still labels the true count.
 */
function withPinned(
    sampled: PassengerPosition[],
    passengers: readonly PassengerPosition[],
    pinnedId: string | null,
): PassengerPosition[] {
    if (pinnedId === null || sampled.some((item) => item.passenger_id === pinnedId)) {
        return sampled;
    }
    const pinned = passengers.find((item) => item.passenger_id === pinnedId);
    return pinned ? [...sampled, pinned].sort(byPassengerId) : sampled;
}

/**
 * Select up to `maxMarkers` passengers to draw out of `passengers`,
 * plus the true (unsampled) count.
 *
 * Given the same passenger list and budget, this always returns the same
 * subset. Within budget, every passenger is included. `pinnedId`, when it
 * names a passenger in the list, is always part of the result.
 */
export function samplePassengers(
    passengers: readonly PassengerPosition[],
    maxMarkers: number,
    pinnedId: string | null = null,
): PassengerSampleResult {
    const trueCount = passengers.length;
    const budget = Math.max(0, Math.floor(maxMarkers));

    if (trueCount <= budget) {
        return {
            sampled: [...passengers].sort(byPassengerId),
            trueCount,
        };
    }

    const sampled = passengers
        .map((passenger) => ({
            passenger,
            hash: hashPassengerId(passenger.passenger_id),
        }))
        .sort((a, b) =>
            // Tie-break on the id so ordering never depends on array position.
            a.hash - b.hash || byPassengerId(a.passenger, b.passenger),
        )
        .slice(0, budget)
        .map(({ passenger }) => passenger)
        .sort(byPassengerId);

    return {
        sampled: withPinned(sampled, passengers, pinnedId),
        trueCount,
    };
}
