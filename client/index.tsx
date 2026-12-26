/* eslint-disable import/prefer-default-export */
/* eslint-disable import/no-import-module-exports */
import React from "react";
import { createRoot } from "react-dom/client";
import { GoogleOAuthProvider } from "@react-oauth/google";
// eslint-disable-next-line import/no-extraneous-dependencies
import ReconnectingEventSource from "reconnecting-eventsource";
import { ErrorBoundary } from "./errorBoundary";
import AuthCtrl from "./auth/authCtrl";
import HeaderCtrl from "./header/headerCtrl";
import App from "./app";
import ChartsCtrl from "./charts/chartsCtrl";
import { ISensor } from "../common/sensor";
import ForecastCtrl from "./forecast/forecastCtrl";
import SettingsCtrl from "./settings/settingsCtrl";
import "./styles.css";
import { IStation } from "../common/allStationsCfg";
import { AllStationsCfgClient } from "../common/allStationsCfgClient";
import { DOM_SENSORS, DOM_SENSORS_DESC } from "../common/domModel";
import {
  STATION_DB_SENSORS,
  STATION_MEASUREMENTS_DESC,
} from "../common/stationModel";
import { CController } from "../common/controller";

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

const appContext: AppContext = new AppContext();
appContext.start();
appContext.authCtrl.authData.setLocation(window.location.pathname);

window.addEventListener("popstate", () => {
  appContext.authCtrl.authData.setLocation(window.location.pathname);
});

if ("serviceWorker" in navigator && window.location.hostname !== "localhost") {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .then((reg) => console.log("ServiceWorker registered:", reg.scope))
      .catch((err) => console.error("ServiceWorker registration failed:", err));
  });
}

function RootApp() {
  const buildClientId = process.env.REACT_APP_GOOGLE_CLIENT_ID || "";
  const [clientId, setClientId] = React.useState(buildClientId);

  React.useEffect(() => {
    if (!buildClientId || buildClientId === "dummy-client-id-for-ci") {
      fetch("/api/config")
        .then((r) => (r.ok ? r.json() : null))
        .then((cfg) => {
          if (cfg?.googleClientId) setClientId(cfg.googleClientId);
        })
        .catch(() => {});
    }
  }, [buildClientId]);

  return (
    <ErrorBoundary>
      <div className="App">
        <div className="bg-aurora" />
        <div className="bg-terrain" />
        <GoogleOAuthProvider clientId={clientId}>
          <App appContext={appContext} />
        </GoogleOAuthProvider>
      </div>
    </ErrorBoundary>
  );
}

const appContainer = document.getElementById("app");
if (appContainer) {
  const root = createRoot(appContainer);
  root.render(<RootApp />);
}
