import { observer } from "mobx-react";
import type { AppContext } from "../appContext";
import { DOM_SENSORS_DESC } from "../common/domModel";
import Text from "../misc/text";
import DomHeatingSettingsModal from "./domHeatingSettingsModal";
import { t } from "../i18n/i18n";

type Props = {
  appContext: AppContext;
};

const DomEnergyOverview = observer(({ appContext }: Props) => {
  const { domData } = appContext.cCtrl;
  const {
    activePowerKw,
    totalCapacityKw,
    activeRoomsCount,
    totalAreaM2,
    totalHeatedAreaM2,
    avgHeatedDensity,
  } = domData;
  const isHeating = activeRoomsCount > 0;
  const isOld = domData.oldData;

  const currentInterval = domData.heatingInterval;
  const stats = domData.heatingStats;
  const intervalStats = stats ? stats[currentInterval] : null;

  const { tarif } = domData.data;
  // Dom ripple/tariff values: 1 = NT (Low tariff), 2 = VT (High tariff)
  const isLowTarif = tarif === 1;
  const isHighTarif = tarif === 2;

  function formatRuntime(minutes: number) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    if (h === 0) return `${m}m`;
    return `${h}h ${m}m`;
  }

  return (
    <div className="flex flex-col gap-3">
      <DomHeatingSettingsModal appContext={appContext} />

      <div className="flex flex-row items-center justify-between">
        <Text>{t("dom.heatingEnergy")}</Text>
        <button
          type="button"
          onClick={() => domData.setSettingsOpen(true)}
          className="text-xs text-light/70 hover:text-white flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 transition-colors"
          title={t("dom.ratingsTooltip")}
        >
          <span>⚙️</span>
          <span>{t("dom.ratings")}</span>
        </button>
      </div>

      {/* Main Executive Summary Tiles */}
      <div className="grid grid-cols-2 gap-3">
        {/* 1. Live Active Power */}
        <div
          className={`min-w-0 p-3.5 rounded-xl border flex flex-col justify-between transition-all ${
            isHeating && !isOld
              ? "bg-linear-to-br/srgb from-[#e07856]/15 via-[#e07856]/5 to-transparent border-[#e07856]/40 shadow-xs shadow-[#e07856]/10"
              : "bg-white/[0.02] border-white/5"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-light/60">
              {t("dom.activeLoad")}
            </span>
            {isHeating && !isOld && (
              <span className="w-2 h-2 shrink-0 rounded-full bg-orange shadow-[0_0_8px_#e07856]" />
            )}
          </div>
          <div className="my-1.5">
            <span
              className={`text-xl md:text-2xl font-bold tabular-nums whitespace-nowrap ${
                isHeating && !isOld ? "text-orange" : "text-white/80"
              }`}
            >
              {isOld ? "-" : `${activePowerKw.toFixed(2)} kW`}
            </span>
          </div>
          <span className="text-[11px] text-light/55 leading-snug">
            {isOld
              ? t("dom.staleData")
              : t("dom.circuitsActive", {
                  active: activeRoomsCount,
                  cap: totalCapacityKw.toFixed(2),
                })}
          </span>
        </div>

        {/* 2. Today's / Interval Energy Consumption */}
        <div className="min-w-0 p-3.5 rounded-xl border bg-white/[0.02] border-white/5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-light/60">
              {t("dom.consumption")}
            </span>
            <span className="text-[10px] text-cyan font-semibold uppercase shrink-0">
              {currentInterval === "today"
                ? t("dom.today")
                : currentInterval === "yesterday"
                  ? t("dom.yesterday")
                  : currentInterval === "last24h"
                    ? "24h"
                    : currentInterval === "last7d"
                      ? "7d"
                      : currentInterval === "last30d"
                        ? "30d"
                        : currentInterval}
            </span>
          </div>
          <div className="my-1.5">
            <span className="text-xl md:text-2xl font-bold text-cyan tabular-nums whitespace-nowrap">
              {intervalStats != null
                ? `${intervalStats.totalKWh.toFixed(1)}`
                : "-"}
              <span className="text-xs font-normal ml-1 text-cyan/70">kWh</span>
            </span>
          </div>
          <span className="text-[11px] text-light/55 leading-snug">
            {intervalStats != null
              ? t("dom.runtime", {
                  time: formatRuntime(intervalStats.totalRuntimeMinutes),
                })
              : t("dom.heatingRuntime")}
          </span>
        </div>

        {/* 3. Tariff Status */}
        <div
          role="button"
          tabIndex={0}
          onClick={() =>
            appContext.setMeasurementAndLoad(DOM_SENSORS_DESC.TARIF)
          }
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              appContext.setMeasurementAndLoad(DOM_SENSORS_DESC.TARIF);
            }
          }}
          title={t("dom.openTariffChart")}
          className="min-w-0 p-3.5 rounded-xl border bg-white/[0.02] hover:bg-white/[0.04] border-white/5 flex flex-col justify-between cursor-pointer transition-colors"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-light/60">
              {t("dom.electricityRate")}
            </span>
            <span className="shrink-0">⚡</span>
          </div>
          <div className="my-1.5 flex items-center gap-1.5">
            <span
              className={`px-2 py-0.5 rounded-md text-xs font-bold whitespace-nowrap ${
                isLowTarif
                  ? "bg-green/15 text-green border border-green/35"
                  : isHighTarif
                    ? "bg-yellow/15 text-yellow border border-yellow/35"
                    : "bg-white/10 text-light/60 border border-white/15"
              }`}
            >
              {isLowTarif
                ? t("dom.ntLow")
                : isHighTarif
                  ? t("dom.vtHigh")
                  : "-"}
            </span>
          </div>
          <span className="text-[11px] text-light/55 leading-snug">
            {isLowTarif
              ? t("dom.cheaperRate")
              : isHighTarif
                ? t("dom.standardRate")
                : t("dom.waitingForData")}
          </span>
        </div>

        {/* 4. Total Capacity & Area */}
        <div className="min-w-0 p-3.5 rounded-xl border bg-white/[0.02] border-white/5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-light/60">
              {t("dom.heatedArea")}
            </span>
            <span className="shrink-0">🏠</span>
          </div>
          <div className="my-1.5 flex items-baseline gap-1.5 flex-wrap">
            <span className="text-xl md:text-2xl font-bold text-white/90 tabular-nums whitespace-nowrap">
              {totalHeatedAreaM2}
              <span className="text-xs font-normal ml-1 text-light/60">m²</span>
            </span>
            <span className="text-[11px] text-light/45 font-normal whitespace-nowrap">
              {t("dom.totalArea", { area: totalAreaM2 })}
            </span>
          </div>
          <span
            className="text-[11px] text-light/55 leading-snug"
            title={t("dom.capacityTooltip", {
              kw: totalCapacityKw.toFixed(2),
              watts: Math.round(totalCapacityKw * 1000),
              density: avgHeatedDensity,
              foilArea: domData.foilsHeatedAreaM2,
              foilKw: domData.foilsCapacityKw.toFixed(2),
              foilDensity: Math.round(
                (domData.foilsCapacityKw * 1000) / domData.foilsHeatedAreaM2,
              ),
              matArea: domData.matsHeatedAreaM2,
              matKw: domData.matsCapacityKw.toFixed(2),
              matDensity: Math.round(
                (domData.matsCapacityKw * 1000) / domData.matsHeatedAreaM2,
              ),
            })}
          >
            {t("dom.capacitySummary", {
              kw: totalCapacityKw.toFixed(2),
              density: avgHeatedDensity,
              watts: Math.round(totalCapacityKw * 1000),
            })}
          </span>
        </div>
      </div>

      {/* Consumption Interval Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-1 px-1">
        <span className="text-[11px] text-light/50">{t("dom.history")}</span>
        <div className="flex flex-wrap items-center p-0.5 rounded-lg bg-black/30 border border-white/[0.06] text-[11px]">
          {(
            [
              ["today", t("dom.today")],
              ["yesterday", t("dom.yesterday")],
              ["last24h", "24h"],
              ["last7d", "7d"],
              ["last30d", "30d"],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              className={`segmented-btn py-0.5! px-2! ${
                currentInterval === val ? "active" : ""
              }`}
              onClick={() => domData.setHeatingInterval(val)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
});

export default DomEnergyOverview;
