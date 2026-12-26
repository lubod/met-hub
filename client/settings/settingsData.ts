import { action, makeObservable, observable } from "mobx";

export interface MqttSettings {
  enabled: boolean;
  haDiscovery: boolean;
  topicBase: string;
}

export interface RetentionSettings {
  enabled: boolean;
  days: number;
  hour: number;
}

export interface BridgeSettings {
  autoClaim: boolean;
  autoClaimMaxPerDay: number;
  forwardUpstream: boolean;
  upstreamWuUrl: string;
  upstreamEcowittUrl: string;
}

export interface RuntimeInfo {
  mqttClients: number;
  retentionLastRun: string | null;
}

export interface MqttCredentials {
  username: string;
  password: string;
  brokerUrl: string;
  discoveryPrefix: string;
}

export interface ManagedStation {
  id: string;
  place: string;
  type: string;
  lat: number;
  lon: number;
  public: boolean;
  owner: string;
  ownerEmail: string;
  sharedWith: string[];
  canDelete: boolean;
}

class SettingsData {
  loading = false;

  loaded = false;

  saving: string | null = null;

  error = "";

  mqtt: MqttSettings = { enabled: false, haDiscovery: true, topicBase: "methub" };

  retention: RetentionSettings = { enabled: false, days: 730, hour: 3 };

  bridge: BridgeSettings = {
    autoClaim: false,
    autoClaimMaxPerDay: 5,
    forwardUpstream: false,
    upstreamWuUrl: "",
    upstreamEcowittUrl: "",
  };

  runtime: RuntimeInfo = { mqttClients: 0, retentionLastRun: null };

  report: string = "";

  creds: MqttCredentials | null = null;

  stations: ManagedStation[] = [];

  stationsLoading = false;

  stationError = "";

  constructor() {
    makeObservable(this, {
      loading: observable,
      loaded: observable,
      saving: observable,
      error: observable,
      mqtt: observable,
      retention: observable,
      bridge: observable,
      runtime: observable,
      report: observable,
      creds: observable,
      stations: observable,
      stationsLoading: observable,
      stationError: observable,
      load: action,
      setLoading: action,
      setLoaded: action,
      setRuntime: action,
      setReport: action,
      setMqtt: action,
      setRetention: action,
      setBridge: action,
      setCreds: action,
      clearCreds: action,
      setError: action,
      setSaving: action,
      setStations: action,
      setStationsLoading: action,
      setStationError: action,
      updateManagedStation: action,
      removeManagedStation: action,
      reset: action,
    });
  }

  load(): void {
    this.setLoading(true);
    this.setError("");
    fetch("/api/settings", {
      headers: { "Content-Type": "application/json" },
    })
      .then(async (res) => {
        if (res.status === 403) {
          // Non-admin: admin sections render as read-only placeholders.
          this.setLoaded(true);
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        this.setMqtt(json.settings.mqtt);
        this.setRetention(json.settings.retention);
        this.setBridge(json.settings.bridge);
        this.setRuntime(json.runtime);
        this.setLoaded(true);
      })
      .catch((err) => {
        this.setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        this.setLoading(false);
      });
  }

  setLoading(loading: boolean): void {
    this.loading = loading;
  }

  setLoaded(loaded: boolean): void {
    this.loaded = loaded;
  }

  setRuntime(runtime: RuntimeInfo): void {
    this.runtime = runtime;
  }

  setReport(report: string): void {
    this.report = report;
  }

  reset(): void {
    this.loading = false;
    this.loaded = false;
    this.saving = null;
    this.error = "";
    this.mqtt = { enabled: false, haDiscovery: true, topicBase: "methub" };
    this.retention = { enabled: false, days: 730, hour: 3 };
    this.bridge = {
      autoClaim: false,
      autoClaimMaxPerDay: 5,
      forwardUpstream: false,
      upstreamWuUrl: "",
      upstreamEcowittUrl: "",
    };
    this.runtime = { mqttClients: 0, retentionLastRun: null };
    this.report = "";
    this.creds = null;
    this.stations = [];
    this.stationsLoading = false;
    this.stationError = "";
  }

  setMqtt(value: MqttSettings): void {
    this.mqtt = value;
  }

  setRetention(value: RetentionSettings): void {
    this.retention = value;
  }

  setBridge(value: BridgeSettings): void {
    this.bridge = value;
  }

  setCreds(value: MqttCredentials | null): void {
    this.creds = value;
  }

  clearCreds(): void {
    this.creds = null;
  }

  setError(message: string): void {
    this.error = message;
  }

  setSaving(section: string | null): void {
    this.saving = section;
  }

  setStations(stations: ManagedStation[]): void {
    this.stations = stations;
  }

  setStationsLoading(loading: boolean): void {
    this.stationsLoading = loading;
  }

  setStationError(message: string): void {
    this.stationError = message;
  }

  updateManagedStation(updated: ManagedStation): void {
    this.stations = this.stations.map((s) =>
      s.id === updated.id ? updated : s,
    );
  }

  removeManagedStation(id: string): void {
    this.stations = this.stations.filter((s) => s.id !== id);
  }
}

export default SettingsData;
