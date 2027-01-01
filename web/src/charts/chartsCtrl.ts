import type { ISensor } from "../common/sensor";
import AuthData from "../auth/authData";
import ChartsData, { type IChartsRange } from "./chartsData";
import type { IStation } from "../common/station";

export function computeChartDomains(
  min: number | null,
  max: number | null,
  couldBeNegative: boolean,
  y2: string,
): { yDomainMin: number; yDomainMax: number } {
  const span = min !== null && max !== null ? Math.max(1, max - min) : 1;
  const pad = span * 0.05;
  let yDomainMin = min !== null && max !== null ? Math.floor(min - pad) : 0;
  const yDomainMax = min !== null && max !== null ? Math.ceil(max + pad) : 0;
  if (min !== null && !couldBeNegative && yDomainMin < 0) {
    yDomainMin = 0;
  }
  if (y2 !== "" && y2.endsWith("_heat")) {
    yDomainMin = 0;
  }
  return { yDomainMin, yDomainMax };
}

class ChartsCtrl {
  chartsData: ChartsData;

  authData: AuthData;

  timer: ReturnType<typeof setInterval> | null = null;

  // Monotonic token: responses from superseded loads are discarded.
  loadSeq: number = 0;

  constructor(authData: AuthData) {
    this.authData = authData;
    this.chartsData = new ChartsData();
  }

  setStation(station: IStation | null) {
    if (this.timer != null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.chartsData.setStation(station);
    if (station != null) {
      this.reload();
      this.timer = setInterval(() => {
        this.reload();
      }, 60000);
    }
  }

  start() {}

  async reload() {
    if (this.chartsData.station == null) {
      return;
    }
    this.load(
      this.chartsData.range,
      this.chartsData.page,
      this.chartsData.sensor,
      this.chartsData.station.id,
    );
  }

  async load(
    range: IChartsRange,
    p: number,
    m: ISensor | null,
    stationID: string | null,
  ) {
    if (this.chartsData.station == null) {
      console.debug("no station -> no load");
      return;
    }
    if (
      !this.authData.isAuth ||
      this.chartsData.station.canViewHistory !== true
    ) {
      console.debug("no history access -> no load");
      return;
    }
    if (m == null || stationID == null) {
      console.debug("no stationID -> no load");
      return;
    }
    const seq = ++this.loadSeq;
    try {
      this.chartsData.setLoading(true);
      const o = range.sec * 1000;
      // return new Promise((resolve) => setTimeout(resolve, 2000));
      const start = new Date(Date.now() - o + p * o);
      const end = new Date(Date.now() + p * o);
      let url = `/api/loadData?stationID=${stationID}&start=${start.toISOString()}&end=${end.toISOString()}&measurement=`;
      url += `${m.col}`;
      if (m.col2 !== "") {
        url += `:${m.col2}`;
      }
      console.debug(url);

      const response = await fetch(url, {
        headers: {
          "Content-Type": "application/json",
        },
      });

      if (!response.ok) {
        // Keep last-good chart/stats; surface in console only.
        throw new Error(`An error has occured: ${response.status}`);
      }

      const newData = await response.json();
      if (seq !== this.loadSeq) return;
      if (newData == null) return;
      const num = (v: unknown): number | null => {
        const parsed = v != null ? parseFloat(String(v)) : Number.NaN;
        return Number.isFinite(parsed) ? parsed : null;
      };
      const min = num(newData.stats.min);
      const max = num(newData.stats.max);
      const last = num(newData.stats.last);
      const first = num(newData.stats.first);
      const avg = num(newData.stats.avg);
      const total: number | null = null;
      // const y = m.col;
      const y2 = m.col2;
      const sum: number | null = total;
      const { yDomainMin, yDomainMax } = computeChartDomains(
        min,
        max,
        m.couldBeNegative,
        y2,
      );

      for (const item of newData.data) {
        item.timestamp = Number(item.timestamp);
        item.val =
          item.min != null && item.max != null ? [item.min, item.max] : null;
      }
      // console.debug("loaded data", min, max, avg, sum, newData);

      this.chartsData.setNewData(false, newData.data, {
        min,
        max,
        avg,
        sum,
        yDomainMin,
        yDomainMax,
        label: m.label,
        unit: m.unit,
        range,
        couldBeNegative: m.couldBeNegative,
        last,
        first,
        xDomainMin: start.getTime(),
        xDomainMax: end.getTime(),
      });
    } catch (e) {
      console.error(e);
    } finally {
      if (seq === this.loadSeq) this.chartsData.setLoading(false);
    }
  }
}

export default ChartsCtrl;
