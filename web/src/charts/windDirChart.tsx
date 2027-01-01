import { observer } from "mobx-react";
import {
  CartesianGrid,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AXIS,
  GRID,
  MARGIN,
  timeAxis,
  TOOLTIP,
  type ChartRow,
} from "./chartParts";
import type { IChartsRange } from "./chartsData";
import { compassAxisLabels, i18n, t } from "../i18n/i18n";

type ChartData = {
  chdata: ChartRow[];
  ykey: string;
  color: string;
  range: IChartsRange;
};

const WindDirChart = observer(({ chdata, ykey, color, range }: ChartData) => {
  const axisLabels = compassAxisLabels[i18n.lang] ?? compassAxisLabels.en;

  return (
    <div className="text-left w-full flex flex-col gap-2">
      {/* Sleek Custom Legend */}
      <div className="flex flex-row flex-wrap gap-4 mb-2 text-xs justify-end pr-4">
        <div className="flex items-center gap-2">
          <span
            className="w-2.5 h-2.5 rounded-full"
            style={{ backgroundColor: color }}
          />
          <span className="text-[rgba(232,230,227,0.65)] font-medium">
            {t("charts.windDirection")}
          </span>
        </div>
      </div>

      <ResponsiveContainer width="100%" aspect={7.0 / 4.0}>
        <ScatterChart data={chdata} margin={MARGIN}>
          <CartesianGrid {...GRID} />
          <XAxis {...timeAxis(chdata, range)} />
          <YAxis
            type="number"
            domain={[0, 360]}
            ticks={[0, 90, 180, 270, 360]}
            {...AXIS}
            tickFormatter={(v) =>
              v === 0 || v === 360
                ? axisLabels.N
                : v === 90
                  ? axisLabels.E
                  : v === 180
                    ? axisLabels.S
                    : v === 270
                      ? axisLabels.W
                      : `${v}°`
            }
            width={35}
          />
          <Tooltip {...TOOLTIP} />
          <Scatter dataKey={ykey} fill={color} isAnimationActive={false} />
        </ScatterChart>
      </ResponsiveContainer>
    </div>
  );
});

export default WindDirChart;
