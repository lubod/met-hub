import AuthData from "./auth/authData";
import DomData from "./dom/domData";
import StationData from "./station/stationData";
import type { IStation } from "./common/station";
export class CController {
  timer: ReturnType<typeof setInterval> | null = null;

  timerTrend: ReturnType<typeof setInterval> | null = null;

  authData: AuthData;

  domData: DomData;

  stationID: string = "";

  stationData: StationData;

  lastHeatingFetch: number = 0;

  lastET0Fetch: number = 0;

  stationSeq: number = 0;

  constructor(authData: AuthData) {
    this.authData = authData;
    this.domData = new DomData();
    this.stationData = new StationData();
  }

  start() {
    this.stop();
    this.fetchData();
    this.fetchTrendData();
    this.timer = setInterval(() => {
      this.fetchData();
    }, 60000);
    this.timerTrend = setInterval(() => {
      this.fetchTrendData();
    }, 300000);
  }

  stop() {
    if (this.timer != null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.timerTrend != null) {
      clearInterval(this.timerTrend);
      this.timerTrend = null;
    }
  }

  getStationID(): string {
    return this.stationID;
  }

  setStation(station: IStation | null) {
    this.stationSeq += 1;
    this.lastET0Fetch = 0;
    if (station == null) {
      this.stationID = "";
      this.stationData.setStation(null);
      return;
    }
    this.stationID = station.id;
    if (station.id === "dom") {
      this.domData.setStation(station);
    } else {
      this.stationData.setStation(station);
    }
  }

  private async privateFetch(url: string): Promise<any | null> {
    try {
      const response = await fetch(url, {
        headers: { "Content-Type": "application/json" },
      });
      if (!response.ok)
        throw new Error(`An error has occured: ${response.status}`);
      return await response.json();
    } catch (e) {
      console.error(e);
      return null;
    }
  }

  private async fetchDomData() {
    const seq = this.stationSeq;
    this.domData.setLoading(true);
    const newData = await this.privateFetch("/api/getLastData/dom");
    if (seq !== this.stationSeq) return;
    if (newData != null) {
      this.domData.processData(newData);
    } else {
      this.domData.checkOldData(new Date());
    }
    this.domData.setLoading(false);
  }

  private async fetchDomTrendData() {
    const seq = this.stationSeq;
    // No pre-clear: processTrendData replaces wholesale on success; on failure
    // the previous (valid) trend stays visible.
    const newData = await this.privateFetch("/api/getTrendData/dom");
    if (seq !== this.stationSeq) return;
    if (newData != null) this.domData.processTrendData(newData);
    await this.fetchDomHeatingData(true);
  }

  async fetchDomHeatingData(force: boolean = false) {
    const now = Date.now();
    if (
      !force &&
      this.domData.heatingStats != null &&
      now - this.lastHeatingFetch < 60000
    ) {
      return;
    }
    const seq = this.stationSeq;
    this.lastHeatingFetch = now;
    const q = this.domData.getPowersQueryString();
    const newData = await this.privateFetch(
      `/api/loadHeatingData/dom${q ? `?${q}` : ""}`,
    );
    if (seq !== this.stationSeq) return;
    if (newData != null) this.domData.processHeatingStats(newData);
  }

  private async fetchSData() {
    if (this.stationData.station == null) {
      console.debug("no station -> no data");
      return;
    }
    const seq = this.stationSeq;
    this.stationData.setLoading(true);
    const newData = await this.privateFetch(
      `/api/getLastData/station/${this.stationID}`,
    );
    if (seq !== this.stationSeq) return;
    // Keep last-good readings on failure; re-check staleness and release the spinner.
    if (newData != null) {
      this.stationData.setData(newData);
    } else {
      this.stationData.checkOldData(new Date());
    }
    this.stationData.setLoading(false);
  }

  private async fetchSDailyET0(force: boolean = false) {
    if (this.stationData.station == null) {
      return;
    }
    const now = Date.now();
    if (
      !force &&
      this.stationData.dailyET0 != null &&
      now - this.lastET0Fetch < 60000
    ) {
      return;
    }
    const seq = this.stationSeq;
    this.lastET0Fetch = now;
    const newData = await this.privateFetch(
      `/api/getDailyET0/station/${this.stationID}`,
    );
    if (seq !== this.stationSeq) return;
    if (newData != null) this.stationData.setDailyET0(newData);
  }

  private async fetchSTrendData() {
    if (this.stationData.station == null) {
      console.debug("no station -> no trend data");
      return;
    }
    const seq = this.stationSeq;
    const newData = await this.privateFetch(
      `/api/getTrendData/station/${this.stationID}`,
    );
    if (seq !== this.stationSeq) return;
    if (newData != null) this.stationData.setTrendData(newData);
  }

  async fetchRainData() {
    if (this.stationData.station == null) {
      return;
    }
    const seq = this.stationSeq;
    const newData = await this.privateFetch(
      `/api/loadRainData/station/${this.stationID}`,
    );
    if (seq !== this.stationSeq) return;
    if (newData != null) this.stationData.setRaindata(newData);
  }

  async fetchData() {
    if (!this.stationID) return;
    if (this.stationID === "dom") {
      await Promise.all([this.fetchDomData(), this.fetchDomHeatingData()]);
    } else {
      await Promise.all([this.fetchSData(), this.fetchSDailyET0()]);
    }
  }

  async fetchTrendData() {
    if (!this.stationID) return;
    if (this.stationID === "dom") {
      await this.fetchDomTrendData();
    } else {
      await this.fetchSTrendData();
    }
  }
}
