import { observer } from "mobx-react";
import { area, curveMonotoneX, line } from "d3-shape";

type Props = {
  data: Array<number | null>;
  range: number;
  couldBeNegative: boolean;
  color: string;
};

const WIDTH = 80;
const HEIGHT = 32;
const TOP = 2;

function round(value: number, precision: number) {
  const multiplier = 10 ** precision;
  return Math.round(value * multiplier) / multiplier;
}

/** Lowest and highest value of the axis: `range` around the average, more when the values need it. */
export function trendDomain(
  values: number[],
  range: number,
  couldBeNegative: boolean,
): [number, number] {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const avg = values.reduce((sum, v) => sum + v, 0) / values.length;
  let low = round(avg - range / 2, 1);
  const high = round(avg + range / 2, 1);
  if (max - min > range) return [min, max];
  if (low < 0 && !couldBeNegative) low = 0;
  return [Math.min(low, min), Math.max(high, max)];
}

/** The small line under a value. Drawn here, so that the first page does not wait for the chart library. */
const Trend = observer(({ data, range, couldBeNegative, color }: Props) => {
  const values = (data ?? []).slice();
  const known = values.filter((v) => v != null);
  const gradId = `tg-${color.replace("#", "")}`;
  let fill: string | null = null;
  let stroke: string | null = null;

  if (known.length > 0) {
    const [low, high] = trendDomain(known, range, couldBeNegative);
    const x = (_: unknown, i: number) =>
      values.length > 1 ? (i * WIDTH) / (values.length - 1) : WIDTH / 2;
    const y = (v: number | null) =>
      HEIGHT - (((v ?? low) - low) / (high - low || 1)) * (HEIGHT - TOP);
    const defined = (v: number | null) => v != null;
    fill = area<number | null>(x, HEIGHT, y)
      .defined(defined)
      .curve(curveMonotoneX)(values);
    stroke = line<number | null>(x, y).defined(defined).curve(curveMonotoneX)(
      values,
    );
  }

  return (
    <div className="flex justify-center trend-wrap">
      <svg
        width={WIDTH}
        height={HEIGHT}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.55} />
            <stop offset="100%" stopColor={color} stopOpacity={0.0} />
          </linearGradient>
        </defs>
        {fill != null && (
          <path d={fill} fill={`url(#${gradId})`} fillOpacity={0.6} />
        )}
        {stroke != null && (
          <path d={stroke} fill="none" stroke={color} strokeWidth={1.5} />
        )}
      </svg>
    </div>
  );
});

export default Trend;
