// AI contribution: 50% or more AI-generated

export interface Point {
    x: number;
    y: number;
}

export type LineId = "rem" | "orange" | "green" | "blue";

export interface PlatformMappingEntry {
    platform_id: string;
    interchange_id: string;
    line_id: LineId;
    direction_id: number;
    direction_label: string;
    stop_id: string;
    stop_name: string;
    route_ids: string[];
}

export type InterchangeMapping = Record<
    string,
    PlatformMappingEntry[]
>;

export interface Station {
    id: string;
    name: string;
    line_id: LineId;
    position: Point;
}

export interface Platform extends PlatformMappingEntry {
    station_id: string;
    source_feed_id: string;
    position: Point;
    color: string;
}

export interface PlatformLayout {
    station_id: string;
    position: Point;
}

export interface TransferCorridor {
    id: string;
    label: string;
    from_platform_id: string;
    to_platform_id: string;
    path: Point[];
}

export interface Connection {
    id: string;
    label: string;
    from_platform_id: string;
    to_platform_id: string;
    corridor_id: string;
}

export type PassengerPhase =
    | "walking"
    | "queued"
    | "waiting"
    | "boarding"
    | "boarded"
    | "missed";

export interface PassengerSample {
    time_s: number;
    position: Point;
    phase: PassengerPhase;
}

export interface PassengerTrack {
    passenger_id: string;
    group_id: string;
    connection_id: string;
    samples: PassengerSample[];
}

export interface PassengerOutcome {
    passenger_id: string;
    connection_id: string;
    alighting_s: number;
    platform_arrival_s: number | null;
    missed_train_ids: string[];
    boarded_train_id: string | null;
    boarding_s: number | null;
    departure_s: number | null;
    transfer_time_s: number | null;
    delay_s: number | null;
    status: "made" | "missed" | "pending";
}

export interface TrainMovementEvent {
    event_type: "train_arrival" | "train_departure";
    train_id: string;
    station_id: string;
    platform_id: string;
    time_s: number;
    scheduled_s: number;
}

export interface DelayBucket {
    start_s: number;
    end_s: number;
    average_passenger_delay_s: number;
    passenger_count: number;
}

export interface HoldEvent {
    time_s: number;
    train_id: string;
    station_id: string;
    platform_id: string;
    applied_s: number;
}

export interface TimeSeriesData {
    start_s: number;
    end_s: number;
    bucket_s: number;
    buckets: DelayBucket[];
    hold_events: HoldEvent[];
}

export interface ModeSwitchEvent {
    time_s: number;
    train_id: string;
    from_mode: "connection_protection" | "headway_regulation";
    to_mode: "connection_protection" | "headway_regulation";
}

// Raw mock data
export interface MockInterchangeData {
    schema_version: 1;
    interchange: {
        id: string;
        name: string;
    };
    start_clock_s: number;
    duration_s: number;
    map: {
        width: number;
        height: number;
    };
    stations: Station[];
    platform_layouts: Record<string, PlatformLayout>;
    corridors: TransferCorridor[];
    connections: Connection[];
    passenger_tracks: PassengerTrack[];
    train_events: TrainMovementEvent[];
}

export interface PassengerPosition {
    passenger_id: string;
    group_id: string;
    connection_id: string;
    position: Point;
    phase: Exclude<PassengerPhase, "boarded">;
}

export interface TrainAtPlatform {
    train_id: string;
    station_id: string;
    platform_id: string;
    arrived_s: number;
}

export interface NetworkSnapshot {
    time_s: number;
    passengers: PassengerPosition[];
    trains_at_platforms: TrainAtPlatform[];
}

export interface PassengerPathPoint {
    time_s: number;
    position: Point;
    phase: PassengerPhase; // Added back so network snapshot interpolation works correctly
}

export interface PassengerMovement {
    passenger_id: string;
    group_id: string;
    connection_id: string;
    start_time_s: number;  
    end_time_s: number;    
    path: PassengerPathPoint[]; // Uses path point with phase included
    status: PassengerPhase;
}

export interface StationViewData
    extends Omit<MockInterchangeData, "platform_layouts"> {
    run_id?: string;
    platforms: Platform[];
    // Export metadata (#307): the validated request settings, the scenario's
    // master seed, and its configured repetition count, read from the run
    // manifest so chart exports (#306) can show what produced the results.
    run_settings?: Record<string, unknown>;
    seed?: number;
    replication_count?: number;
    passenger_outcomes?: PassengerOutcome[];
    passenger_metrics?: {
        total_affected_passengers: number;
        successful_connections: number;
        missed_connections: number;
        average_transfer_time_s: number | null;
        average_passenger_delay_s: number | null;
    };
    passengers: PassengerMovement[]; // Derived movement data included
    time_series?: TimeSeriesData;
    mode_switches?: ModeSwitchEvent[];
}
