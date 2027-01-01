import ReconnectingEventSource from "reconnecting-eventsource";
import AuthCtrl from "./auth/authCtrl";
import ChartsCtrl from "./charts/chartsCtrl";
import { AllStationsCfgClient } from "./common/allStationsCfgClient";
import { DOM_SENSORS, DOM_SENSORS_DESC } from "./common/domModel";
import type { ISensor } from "./common/sensor";
import type { IStation } from "./common/station";
import {
  STATION_DB_SENSORS,
  STATION_MEASUREMENTS_DESC,
} from "./common/stationModel";
import { CController } from "./controller";
import ForecastCtrl from "./forecast/forecastCtrl";
import HeaderCtrl from "./header/headerCtrl";
import SettingsCtrl from "./settings/settingsCtrl";

export class AppContext {
  authCtrl: AuthCtrl;

  headerCtrl: HeaderCtrl;

  chartsCtrl: ChartsCtrl;

  cCtrl: CController;

  forecastCtrl: ForecastCtrl;

  settingsCtrl: SettingsCtrl;

  sseSource: ReconnectingEventSource | null = null;

  listener = (e: MessageEvent) => {
    const parts = (e.data as string).split(":");
    if (parts.length < 2) return;
    const [data, type] = parts;
    if (data === this.cCtrl.getStationID()) {
      if (type === "raw") {
        this.cCtrl.fetchData();
      } else if (type === "minute") {
        this.cCtrl.fetchTrendData();
      }
    }
  };

  constructor() {
    this.authCtrl = new AuthCtrl(this);
    this.headerCtrl = new HeaderCtrl(this);
    this.chartsCtrl = new ChartsCtrl(this.authCtrl.authData);
    this.cCtrl = new CController(this.authCtrl.authData);
    this.forecastCtrl = new ForecastCtrl(this.authCtrl.authData);
    this.settingsCtrl = new SettingsCtrl();
  }

  reconnectEvents() {
    if (this.sseSource) {
      this.sseSource.removeEventListener("message", this.listener);
      this.sseSource.close();
      this.sseSource = null;
    }
    const source = new ReconnectingEventSource("/events");
    source.addEventListener("message", this.listener);
    source.addEventListener("open", () => {
      console.debug("SSE connected");
    });
    source.addEventListener("error", (e) => {
      // ReconnectingEventSource retries with backoff and re-establishes
      // the stream automatically (incl. wake-from-suspend, where Chromium
      // surfaces ERR_NETWORK_IO_SUSPENDED). Log verbosity accordingly.
      console.debug("SSE disconnected, auto-reconnecting:", e);
    });
    this.sseSource = source;
  }

  start() {
    this.authCtrl.start();
    this.headerCtrl.start();
    this.chartsCtrl.start();
    this.cCtrl.start();
    this.forecastCtrl.start();
  }

  setMeasurementAndLoad(measurementDesc: ISensor) {
    this.chartsCtrl.chartsData.setSensor(measurementDesc);
    this.chartsCtrl.reload();
  }

  setStation(station: IStation | null) {
    console.debug("stationID", station);
    if (station == null) {
      this.headerCtrl.setStation(null);
      this.forecastCtrl.setStation(null);
      this.cCtrl.setStation(null);
      this.chartsCtrl.setStation(null);
      return;
    }
    localStorage.setItem("lastStationID", station.id);
    const allowHistory =
      !this.headerCtrl.headerData.isExternalID &&
      station.canViewHistory === true;
    if (allowHistory) {
      if (station.id === "dom") {
        this.chartsCtrl.chartsData.setAllSensors(DOM_SENSORS);
        this.chartsCtrl.chartsData.setSensor(DOM_SENSORS_DESC.LIVING_ROOM_AIR);
      } else {
        this.chartsCtrl.chartsData.setAllSensors(STATION_DB_SENSORS);
        this.chartsCtrl.chartsData.setSensor(
          STATION_MEASUREMENTS_DESC.TEMPERATURE,
        );
      }
    }

    this.headerCtrl.setStation(station);
    this.forecastCtrl.setStation(station);
    this.cCtrl.setStation(station);
    this.cCtrl.fetchData();
    this.cCtrl.fetchTrendData();
    this.chartsCtrl.setStation(allowHistory ? station : null);
  }

  async fetchCfg() {
    console.debug("fetch cfg");
    const cfg = await AllStationsCfgClient.fetchAllStationsCfg();
    this.headerCtrl.setAllStations(cfg);

    const queryParams = new URLSearchParams(window.location.search);
    const id = queryParams.get("id");
    console.debug("External station ID", id);
    const externalStation = AllStationsCfgClient.getStationByID(id);
    if (externalStation != null && externalStation.public) {
      this.headerCtrl.headerData.setIsExternalID(true);
      this.setStation(externalStation);
    } else if (cfg != null && cfg.length > 0) {
      this.headerCtrl.headerData.setIsExternalID(false);
      const lastId = localStorage.getItem("lastStationID");
      const lastStation = cfg.find((s) => s.id === lastId) ?? cfg[0];
      this.setStation(lastStation);
    } else {
      this.headerCtrl.headerData.setIsExternalID(false);
      this.setStation(null);
    }
  }
}
