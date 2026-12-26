import React from "react";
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
import moment from "../misc/dateFormatter";
import { IChartsRange } from "./chartsData";
import { t } from "../i18n/i18n";

type ChartData = {
  chdata: {}[];
  xkey: string;
  ykey: string;
  yDomainMin: number;
  yDomainMax: number;
  color: string;
  range: IChartsRange;
};

const RainChart = observer(({
  chdata,
  xkey,
  ykey,
  yDomainMin,
  yDomainMax,
  color,
  range,
}: ChartData) => {
  const axisFormat = range?.format ?? "HH:mm";
  function formatXAxis(tickItem: string) {
    return moment(parseInt(tickItem, 10)).format(axisFormat);
  }

  function formatLabel(label: string) {
    return moment(parseInt(label, 10)).format("DD.MM.YYYY HH:mm:ss");
  }

  return (
    <div className="text-left w-full flex flex-col gap-2">
      {/* Sleek Custom Legend */}
      <div className="flex flex-row flex-wrap gap-4 mb-2 text-xs justify-end pr-4">
        <div className="flex items-center gap-2">
          <span className="w-3 h-3 rounded-sm opacity-80" style={{ backgroundColor: color }} />
          <span className="text-[rgba(232,230,227,0.65)] font-medium">{t("charts.rainfallAmount")}</span>
        </div>
      </div>

      <ResponsiveContainer width="100%" aspect={7.0 / 4.0}>
        <AreaChart
          data={chdata}
          margin={{
            top: 10,
            right: 10,
            left: -15,
            bottom: 0,
          }}
        >
          <defs>
            <linearGradient id="rainChartGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={color} stopOpacity={0.8} />
              <stop offset="95%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="rgba(255, 255, 255, 0.05)" horizontal vertical={false} strokeDasharray="3 3" />
          <XAxis
            dataKey={xkey}
            tick={{ fill: "rgba(232, 230, 227, 0.45)", fontSize: 10 }}
            tickFormatter={formatXAxis}
            axisLine={false}
            tickLine={false}
            domain={["auto", "auto"]}
            scale="time"
          />
          <YAxis
            type="number"
            domain={[yDomainMin, yDomainMax]}
            tick={{ fill: "rgba(232, 230, 227, 0.45)", fontSize: 10 }}
            axisLine={false}
            tickLine={false}
            tickFormatter={(v) => `${v} mm`}
            width={45}
          />
          <Tooltip
            contentStyle={{
              backgroundColor: "rgba(26, 31, 46, 0.9)",
              backdropFilter: "blur(12px)",
              WebkitBackdropFilter: "blur(12px)",
              border: "1px solid rgba(255, 255, 255, 0.1)",
              borderRadius: "0.5rem",
              fontSize: "0.75rem",
              color: "#e8e6e3",
              padding: "6px 10px",
              boxShadow: "0 4px 16px rgba(0, 0, 0, 0.4)",
            }}
            itemStyle={{ color: "#e8e6e3" }}
            labelStyle={{ color: "rgba(232, 230, 227, 0.6)", fontWeight: 600, marginBottom: "4px" }}
            labelFormatter={formatLabel}
          />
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
});

export default RainChart;

