import { observer } from "mobx-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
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
import { t } from "../i18n/i18n";

type ChartData = {
  chdata: ChartRow[];
  ykey: string;
  yDomainMin: number;
  yDomainMax: number;
  color: string;
  range: IChartsRange;
};

const RainChart = observer(
  ({ chdata, ykey, yDomainMin, yDomainMax, color, range }: ChartData) => {
    return (
      <div className="text-left w-full flex flex-col gap-2">
        {/* Sleek Custom Legend */}
        <div className="flex flex-row flex-wrap gap-4 mb-2 text-xs justify-end pr-4">
          <div className="flex items-center gap-2">
            <span
              className="w-3 h-3 rounded-xs opacity-80"
              style={{ backgroundColor: color }}
            />
            <span className="text-[rgba(232,230,227,0.65)] font-medium">
              {t("charts.rainfallAmount")}
            </span>
          </div>
        </div>

        <ResponsiveContainer width="100%" aspect={7.0 / 4.0}>
          <AreaChart data={chdata} margin={MARGIN}>
            <defs>
              <linearGradient id="rainChartGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={color} stopOpacity={0.8} />
                <stop offset="95%" stopColor={color} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid {...GRID} />
            <XAxis {...timeAxis(chdata, range)} />
            <YAxis
              type="number"
              domain={[yDomainMin, yDomainMax]}
              {...AXIS}
              tickFormatter={(v) => `${v} mm`}
              width={45}
            />
            <Tooltip {...TOOLTIP} />
            <Area
              type="step"
              dataKey={ykey}
              stroke={color}
              fillOpacity={1}
              fill="url(#rainChartGrad)"
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    );
  },
);

export default RainChart;
