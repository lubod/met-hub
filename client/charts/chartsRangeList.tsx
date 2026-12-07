import { Listbox } from "@headlessui/react";
import { ChevronUpDownIcon } from "@heroicons/react/20/solid";
import React from "react";
import { observer } from "mobx-react";
import ChartsCtrl from "./chartsCtrl";
import { chartsRanges } from "./chartsData";
import { t, TranslationKey } from "../i18n/i18n";

type StepsListProps = {
  chartsCtrl: ChartsCtrl;
};

const RANGE_KEYS: Record<number, TranslationKey> = {
  3600: "station.interval1h",
  [3600 * 3]: "charts.range3h",
  [3600 * 6]: "charts.range6h",
  [3600 * 12]: "charts.range12h",
  [3600 * 24]: "station.interval1d",
  [3600 * 24 * 3]: "station.interval3d",
  [3600 * 24 * 7]: "station.interval1w",
  [3600 * 24 * 7 * 4]: "station.interval4w",
  [3600 * 24 * 365]: "station.interval1y",
};

const formatRangeLabel = (sec: number, fallback: string) =>
  RANGE_KEYS[sec] ? t(RANGE_KEYS[sec]) : fallback;

const ChartsRangeList = observer(({ chartsCtrl }: StepsListProps) => (
  <Listbox
    value={chartsCtrl.chartsData.range}
    onChange={(range) => {
      chartsCtrl.chartsData.setRange(range);
      chartsCtrl.reload();
    }}
  >
    <div className="relative">
      <Listbox.Button className="glass-select relative w-full min-w-32 !py-1.5 !pl-3 !pr-8">
        <span className="block truncate">
          {formatRangeLabel(
            chartsCtrl.chartsData.range.sec,
            chartsCtrl.chartsData.range.display,
          )}
        </span>
        <span className="pointer-events-none absolute inset-y-0 right-0 flex items-center pr-2">
          <ChevronUpDownIcon
            className="h-5 w-5 text-light opacity-60"
            aria-hidden="true"
          />
        </span>
      </Listbox.Button>
      <Listbox.Options className="glass-dropdown absolute z-50 overflow-auto mt-1 w-full p-1 text-light">
        {chartsRanges.map((range) => (
          <Listbox.Option
            key={range.sec}
            className="flex w-full items-center rounded-lg px-2 py-1.5 text-sm text-light hover:bg-white/10 cursor-pointer"
            value={range}
          >
            {formatRangeLabel(range.sec, range.display)}
          </Listbox.Option>
        ))}
      </Listbox.Options>
    </div>
  </Listbox>
));

export default ChartsRangeList;
