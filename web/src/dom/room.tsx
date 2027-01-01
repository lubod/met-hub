import { observer } from "mobx-react";
import { DOM_SENSORS_DESC } from "../common/domModel";
import NumberDataWithTrend from "../misc/numberDataWithTrend";
import { t } from "../i18n/i18n";

type RoomProps = {
  air?: number;
  floor?: number;
  required?: number;
  heat?: boolean | null;
  off?: boolean | null;
  low?: boolean | null;
  room: string;
  airTrend?: Array<number | null>;
  floorTrend?: Array<number | null>;
  onClickAir?: any;
  onClickFloor?: any;
  old: boolean;
  areaM2?: number;
  heatedAreaM2?: number;
  heatingType?: "mat" | "foil";
  powerKw?: number;
  kwh?: number;
  runtimeMinutes?: number;
};

function formatRoomRuntime(minutes?: number) {
  if (!minutes || minutes <= 0) return "0m";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function flagBit(val: boolean | null | undefined, old: boolean): string {
  if (old || val == null) return "-";
  return val ? "1" : "0";
}

const Room = observer(
  ({
    air,
    floor,
    required,
    heat,
    off: summer,
    low,
    room,
    airTrend,
    floorTrend,
    onClickAir,
    onClickFloor,
    old,
    areaM2,
    heatedAreaM2,
    heatingType,
    powerKw = 1.0,
    kwh,
    runtimeMinutes,
  }: RoomProps) => {
    const effectiveHeatedArea = heatedAreaM2 ?? areaM2;
    const density =
      effectiveHeatedArea != null && effectiveHeatedArea > 0
        ? Math.round((powerKw * 1000) / effectiveHeatedArea)
        : 0;
    const hslCode = `${flagBit(heat, old)}${flagBit(summer, old)}${flagBit(low, old)}`;
    const hslFlags = [
      {
        letter: "H",
        val: heat,
        activeClass: "bg-orange/20 border-orange/50 text-orange font-bold",
        title:
          old || heat == null
            ? t("dom.hslUnknown", { flag: "H" })
            : heat
              ? t("dom.hslHeatOn")
              : t("dom.hslHeatOff"),
      },
      {
        letter: "S",
        val: summer,
        activeClass: "bg-yellow/20 border-yellow/50 text-yellow font-bold",
        title:
          old || summer == null
            ? t("dom.hslUnknown", { flag: "S" })
            : summer
              ? t("dom.hslSummerOn")
              : t("dom.hslSummerOff"),
      },
      {
        letter: "L",
        val: low,
        activeClass: "bg-cyan/20 border-cyan/50 text-cyan font-bold",
        title:
          old || low == null
            ? t("dom.hslUnknown", { flag: "L" })
            : low
              ? t("dom.hslLowOn")
              : t("dom.hslLowOff"),
      },
    ];

    return (
      <div className="flex flex-col gap-3 p-3.5 rounded-2xl bg-white/[0.015] border border-white/5 hover:border-white/10 transition-colors">
        {/* Room Header with Area & Status Badges */}
        <div className="flex flex-row flex-wrap items-center justify-between gap-2 border-b border-white/5 pb-2.5">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <span className="font-bold text-sm tracking-wide text-white">
              {room}
            </span>
            {areaM2 != null && (
              <span
                className="text-[11px] px-2 py-0.5 rounded-md bg-white/[0.06] text-light/70 font-medium whitespace-nowrap"
                title={
                  heatedAreaM2 != null
                    ? t("dom.roomTooltipMatFoil", {
                        area: areaM2,
                        type:
                          heatingType === "mat"
                            ? t("dom.heatingMat")
                            : t("dom.heatingFoil"),
                        heatedArea: heatedAreaM2,
                        density,
                        watts: Math.round(powerKw * 1000),
                      })
                    : t("dom.roomTooltipSimple", { area: areaM2, density })
                }
              >
                {areaM2} m²
              </span>
            )}
            {/* Heating technology: Mat (bathroom) vs Foil (other rooms) */}
            {heatingType != null && (
              <span
                className={`px-1.5 py-0.5 rounded-sm text-[10px] font-semibold border whitespace-nowrap ${
                  heatingType === "mat"
                    ? "bg-purple/15 border-purple/35 text-purple"
                    : "bg-blue/15 border-blue/35 text-blue"
                }`}
                title={
                  heatingType === "mat"
                    ? t("dom.heatingTechMatTooltip", {
                        heatedArea: effectiveHeatedArea ?? "",
                        density,
                      })
                    : t("dom.heatingTechFoilTooltip", {
                        heatedArea: effectiveHeatedArea ?? "",
                        density,
                      })
                }
              >
                {heatingType === "mat" ? t("dom.mat") : t("dom.foil")}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {/* Heating / Power status */}
            {!old && heat ? (
              <div
                className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-orange/20 border border-orange/40 text-orange font-bold text-xs shadow-xs shadow-orange/20 whitespace-nowrap"
                title={t("dom.heatingActiveTooltip", {
                  kw: powerKw.toFixed(2),
                  watts: Math.round(powerKw * 1000),
                })}
              >
                <span className="text-xs">🔥</span>
                <span className="tabular-nums">{powerKw.toFixed(2)} kW</span>
              </div>
            ) : (
              <div
                className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-white/[0.04] border border-white/10 text-light/50 font-medium text-xs whitespace-nowrap"
                title={t("dom.heatingIdleTooltip", {
                  kw: powerKw.toFixed(2),
                  watts: Math.round(powerKw * 1000),
                })}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-white/20" />
                <span className="tabular-nums">0.00 kW</span>
              </div>
            )}

            {/* Period Energy Consumption (kWh) */}
            {kwh != null && (
              <span
                className="px-2 py-0.5 rounded-full bg-cyan/10 border border-cyan/25 text-cyan text-[11px] font-semibold tabular-nums whitespace-nowrap"
                title={t("dom.kwhTooltip", {
                  kwh: kwh.toFixed(2),
                  runtime: formatRoomRuntime(runtimeMinutes),
                  watts: Math.round(powerKw * 1000),
                })}
              >
                ⚡ {kwh.toFixed(2)} kWh
              </span>
            )}
          </div>
        </div>

        {/* Two balanced rows: Air & Floor sparklines on top; Target & HSL flags below */}
        <div className="flex flex-col gap-2.5">
          <div className="grid grid-cols-2 gap-2.5">
            <NumberDataWithTrend
              sensor={{
                ...DOM_SENSORS_DESC.ROOM,
                id: "room_air",
                label: t("dom.air"),
              }}
              value={air ?? null}
              trend={airTrend ?? []}
              onClick={onClickAir}
              old={old}
            />
            <NumberDataWithTrend
              sensor={{
                ...DOM_SENSORS_DESC.ROOM,
                id: "room_floor",
                label: t("dom.floor"),
              }}
              value={floor ?? null}
              trend={floorTrend ?? []}
              onClick={onClickFloor}
              old={old}
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="rounded-xl bg-white/[0.02] border border-white/[0.06] px-3 py-2 flex items-center justify-between gap-2 min-w-0">
              <span className="metric-label">{t("dom.req")}</span>
              <div className="flex items-baseline whitespace-nowrap">
                <span className="text-base font-light tracking-tight text-light tabular-nums">
                  {old || required == null
                    ? "–"
                    : required.toFixed(DOM_SENSORS_DESC.ROOM.fix)}
                </span>
                {!old && required != null && (
                  <span className="text-xs font-normal ml-1 opacity-60">
                    {DOM_SENSORS_DESC.ROOM.unit}
                  </span>
                )}
              </div>
            </div>

            <div
              className="rounded-xl bg-white/[0.02] border border-white/[0.06] px-3 py-2 flex items-center justify-between gap-2 min-w-0"
              title={t("dom.hslTooltip", { code: hslCode })}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="metric-label">HSL</span>
                <span className="hidden sm:inline font-mono text-[11px] text-light/45 tabular-nums">
                  {hslCode}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {hslFlags.map((flag) => {
                  const chipClass =
                    old || flag.val == null
                      ? "bg-white/[0.02] border-white/5 text-light/20 font-medium"
                      : flag.val
                        ? flag.activeClass
                        : "bg-white/[0.04] border-white/10 text-light/35 font-medium";
                  return (
                    <span
                      key={flag.letter}
                      className={`w-5 h-5 inline-flex items-center justify-center rounded-sm border text-[10px] leading-none ${chipClass}`}
                      title={flag.title}
                    >
                      {flag.letter}
                    </span>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  },
);

export default Room;
