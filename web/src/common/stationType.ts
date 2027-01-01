import type { StationType as Name } from "../api/StationType";

export const StationType = {
  Dom: "Dom",
  Garni1025Arcus: "Garni 1025 Arcus",
  GoGenMe3900: "GoGen Me 3900",
  WU: "Weather Underground",
  Ecowitt: "Ecowitt",
  Json: "JSON",
} as const satisfies Record<string, Name>;

export type StationType = Name;
