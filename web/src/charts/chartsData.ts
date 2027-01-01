import { action, makeObservable, observable } from "mobx";
import type { ChartRow } from "./chartParts";
import type { ISensor } from "../common/sensor";
import type { IStation } from "../common/station";

export interface IChartsRange {
  display: string;
  sec: number;
  format: string;
}

export class CData {
  min!: number | null;

  max!: number | null;

  avg!: number | null;

  sum!: number | null;

  yDomainMin!: number;

  yDomainMax!: number;

  label!: string;

  unit!: string;

  range!: IChartsRange;

  couldBeNegative!: boolean;

  last!: number | null;

  first!: number | null;

  xDomainMin!: number;

  xDomainMax!: number;
}

export const chartsRanges: Array<IChartsRange> = [
  { display: "1 hour", sec: 3600, format: "HH:mm" },
  { display: "3 hours", sec: 3600 * 3, format: "HH:mm" },
  { display: "6 hours", sec: 3600 * 6, format: "HH:mm" },
  { display: "12 hours", sec: 3600 * 12, format: "HH:mm" },
  { display: "1 day", sec: 3600 * 24, format: "HH:mm" },
  { display: "3 days", sec: 3600 * 24 * 3, format: "HH:mm" },
  { display: "1 week", sec: 3600 * 24 * 7, format: "DD.MM" },
  { display: "4 weeks", sec: 3600 * 24 * 7 * 4, format: "DD.MM" },
  { display: "1 year", sec: 3600 * 24 * 365, format: "MMM" },
];

class ChartsData {
  hdata: ChartRow[] = [];

  cdata: CData = new CData();

  page: number = 0;

  range: IChartsRange = chartsRanges[4];

  sensor: ISensor | null = null;

  allSensors: ISensor[] | null = null;

  loading: boolean = true;

  station: IStation | null = null;

  constructor() {
    makeObservable(this, {
      // Recharts freezes what it draws, which an observable array does not allow.
      hdata: observable.ref,
      cdata: observable,
      page: observable,
      range: observable,
      sensor: observable,
      allSensors: observable,
      loading: observable,
      station: observable,
      setHdata: action,
      setCdata: action,
      setSensor: action,
      setAllSensors: action,
      setRange: action,
      setPage: action,
      setLoading: action,
      setStation: action,
      setNewData: action,
    });
  }

  setStation(station: IStation | null) {
    this.station = station;
  }

  setLoading(loading: boolean) {
    this.loading = loading;
  }

  setHdata(newHdata: ChartRow[]) {
    this.hdata = newHdata;
  }

  setCdata(newCdata: CData) {
    this.cdata = newCdata;
  }

  setSensor(sensor: ISensor | null) {
    this.sensor = sensor;
  }

  setAllSensors(measurements: ISensor[] | null) {
    this.allSensors = measurements;
  }

  setRange(range: IChartsRange) {
    this.range = range;
  }

  setPage(page: number) {
    this.page = page;
  }

  setNewData(loading: boolean, newHdata: ChartRow[], newCdata: CData) {
    this.hdata = newHdata;
    this.cdata = newCdata;
    this.loading = loading;
  }
}

export default ChartsData;
