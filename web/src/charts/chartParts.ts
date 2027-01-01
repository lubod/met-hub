import moment from "../misc/dateFormatter";
import type { IChartsRange } from "./chartsData";

/** One point as the server sends it. A second sensor comes under its own name. */
export interface ChartRow {
  timestamp: number;
  // the database sends some numbers as text
  min: number | string | null;
  max: number | string | null;
  /** Lowest and highest value for the chart that fills the space between them. */
  val?: [number | string, number | string] | null;
  rain?: number;
}

export const MARGIN = { top: 10, right: 10, left: -15, bottom: 0 };

export const AXIS = {
  tick: { fill: "rgba(232, 230, 227, 0.45)", fontSize: 10 },
  axisLine: false,
  tickLine: false,
};

export const GRID = {
  stroke: "rgba(255, 255, 255, 0.05)",
  horizontal: true,
  vertical: false,
  strokeDasharray: "3 3",
};

export const TOOLTIP = {
  contentStyle: {
    backgroundColor: "rgba(26, 31, 46, 0.9)",
    backdropFilter: "blur(12px)",
    WebkitBackdropFilter: "blur(12px)",
    border: "1px solid rgba(255, 255, 255, 0.1)",
    borderRadius: "0.5rem",
    fontSize: "0.75rem",
    color: "#e8e6e3",
    padding: "6px 10px",
    boxShadow: "0 4px 16px rgba(0, 0, 0, 0.4)",
  },
  itemStyle: { color: "#e8e6e3" },
  labelStyle: {
    color: "rgba(232, 230, 227, 0.6)",
    fontWeight: 600,
    marginBottom: "4px",
  },
  labelFormatter: (label: unknown) =>
    moment(Number(label)).format("DD.MM.YYYY HH:mm:ss"),
};

/** Writes the time under the axis the way the chosen range needs it. */
export const axisTime = (range?: IChartsRange) => (tick: unknown) =>
  moment(Number(tick)).format(range?.format ?? "HH:mm");

/** A time axis from the first to the last point, labelled at the points themselves. */
export const timeAxis = (data: ChartRow[] | null, range?: IChartsRange) => ({
  ...AXIS,
  dataKey: "timestamp",
  type: "number" as const,
  scale: "time" as const,
  domain: ["dataMin", "dataMax"] as const,
  ticks: (data ?? []).map((d) => d.timestamp),
  tickFormatter: axisTime(range),
});
