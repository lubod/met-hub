import React from "react";
import { observer } from "mobx-react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import moment from "../misc/dateFormatter";
import { AppContext } from "..";
import { t, tSensor } from "../i18n/i18n";

type ChartData = {
  chdata: {}[];
  xkey: string;
  appContext: AppContext;
};

const Chart = observer(({ chdata, xkey, appContext }: ChartData) => {
  const {sensor} = appContext.chartsCtrl.chartsData;
  if (!sensor) {
    return null;
  }
  const y2key = sensor.col2;
  const { yDomainMin, yDomainMax, range, xDomainMin, xDomainMax } =
    appContext.chartsCtrl.chartsData.cdata;
  const { color, unit } = sensor;
  const sensorLabel = tSensor(sensor.id, sensor.label);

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
          <span className="text-[rgba(232,230,227,0.65)] font-medium">
            {sensorLabel} {t("charts.rangeSuffix")}
          </span>
        </div>
        {y2key && (
          <div className="flex items-center gap-2">
            <span className="w-3 h-0.5" style={{ backgroundColor: "#c97b8e" }} />
            <span className="text-[rgba(232,230,227,0.65)] font-medium">
              {sensor.table === "dom"
                ? y2key.endsWith("_heat")
                  ? t("charts.heatingState")
                  : y2key.endsWith("_reqall")
                  ? t("charts.targetSetpoint")
                  : sensor.col2
                : `${t("charts.indoorPrefix")} ${sensorLabel}`}
            </span>
          </div>
        )}
      </div>

      <ResponsiveContainer width="100%" aspect={7.0 / 4.0}>
        <ComposedChart
          data={chdata}
          margin={{
            top: 10,
            right: 10,
            left: -15,
            bottom: 0,
          }}
        >
          <CartesianGrid stroke="rgba(255, 255, 255, 0.05)" horizontal vertical={false} strokeDasharray="3 3" />
          {unit === "°C" && yDomainMin < 0 && yDomainMax > 0 && (
            <ReferenceLine
              y={0}
              stroke="#6ba3a8"
              strokeOpacity={0.8}
              strokeWidth={1.5}
              label={{
                position: "left",
                offset: -5,
                children: "0°C",
                fill: "#6ba3a8",
                fillOpacity: 0.9,
                fontSize: 10,
              }}
            />
          )}
          <XAxis
            dataKey={xkey}
            tick={{ fill: "rgba(232, 230, 227, 0.45)", fontSize: 10 }}
            tickFormatter={formatXAxis}
            axisLine={false}
            tickLine={false}
            domain={[xDomainMin, xDomainMax]}
            scale="time"
            type="number"
          />
          <YAxis
            type="number"
            domain={[yDomainMin, yDomainMax]}
            tick={{ fill: "rgba(232, 230, 227, 0.45)", fontSize: 10 }}
            axisLine={false}
            tickLine={false}
            tickFormatter={(v) => `${v}${unit}`}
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
            type="monotoneX"
            dataKey="val"
            stroke={color}
            fillOpacity={1}
            fill="url(#historyChartGrad)"
            isAnimationActive
          />
          <Line
            type="monotoneX"
            dataKey={y2key}
            stroke="#c97b8e"
            dot={false}
            strokeWidth={2}
            isAnimationActive
          />
          <defs>
            <linearGradient id="historyChartGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor={color} stopOpacity={0.8} />
              <stop offset="95%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
});

export default Chart;

