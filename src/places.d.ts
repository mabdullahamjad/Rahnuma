import type { Data, Journey, SearchPlace } from './transitTypes';
export function rankSearchPlaces(places: SearchPlace[], query: string, limit?: number): SearchPlace[];
export type WalkingTransferCandidate = { fromStopId: string; toStopId: string; distanceMeters: number };
export function buildWalkingTransferCandidates(data: Data, maxStraightMeters?: number): WalkingTransferCandidate[];
export function planJourneys(data: Data, origin: SearchPlace | null, destination: SearchPlace | null, walkingTransferCandidates?: WalkingTransferCandidate[]): Journey[];
