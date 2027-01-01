import type { StationSummary } from "../api/StationSummary";
import type { StationType } from "../api/StationType";

export type IStation = StationSummary;

/** What the "add station" form sends. */
export interface NewStation {
  lat: number;
  lon: number;
  place: string;
  type: StationType;
  passkey: string;
  public: boolean;
}
