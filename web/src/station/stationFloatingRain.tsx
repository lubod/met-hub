import { observer } from "mobx-react";
import type { AppContext } from "../appContext";
import NumberDataAlone from "../misc/numberDataAlone";
import { t, type TranslationKey } from "../i18n/i18n";

type Props = {
  appContext: AppContext;
};

type RainIntervalRow = { interval: string; sum: number };

// The API may return fewer aggregates than the UI renders (partial history);
// missing cells render as empty instead of crashing the whole app.
function rainSum(
  raindata: RainIntervalRow[] | null,
  index: number,
): number | null {
  const row = raindata?.[index];
  if (row == null || row.sum == null) return null;
  const parsed = parseFloat(String(row.sum));
  return Number.isFinite(parsed) ? parsed : null;
}

const INTERVALS: Array<{ key: TranslationKey; index: number }> = [
  { key: "station.interval1h", index: 0 },
  { key: "station.interval3h", index: 1 },
  { key: "station.interval6h", index: 2 },
  { key: "station.interval12h", index: 3 },
  { key: "station.interval1d", index: 4 },
  { key: "station.interval3d", index: 5 },
  { key: "station.interval1w", index: 6 },
  { key: "station.interval4w", index: 7 },
];

const StationFloatingRain = observer(({ appContext }: Props) => (
  <div className="grid grid-cols-2 gap-2.5">
    {INTERVALS.map(({ key, index }) => (
      <div key={key}>
        <NumberDataAlone
          label={t(key)}
          value={rainSum(appContext.cCtrl.stationData.raindata, index)}
          unit=""
          fix={1}
          old={false}
        />
      </div>
    ))}
  </div>
));

export default StationFloatingRain;
