import { action, makeObservable, observable } from "mobx";
import type { Bridge } from "../api/Bridge";
import type { ManagedStation } from "../api/ManagedStation";
import type { Retention } from "../api/Retention";
import type { Runtime } from "../api/Runtime";
import type { SettingsReply } from "../api/SettingsReply";

const DEFAULT_RETENTION: Retention = { enabled: false, days: 730, hour: 3 };
const DEFAULT_BRIDGE: Omit<Bridge, "ownerId"> = {
  autoClaim: false,
  autoClaimMaxPerDay: 5,
  forwardUpstream: false,
  upstreamWuUrl: "",
  upstreamEcowittUrl: "",
};

class SettingsData {
  loading = false;

  loaded = false;

  saving: string | null = null;

  error = "";

  retention = DEFAULT_RETENTION;

  bridge = DEFAULT_BRIDGE;

  runtime: Runtime = { retentionLastRun: null };

  report: string = "";

  stations: ManagedStation[] = [];

  stationsLoading = false;

  stationError = "";

  constructor() {
    makeObservable(this, {
      loading: observable,
      loaded: observable,
      saving: observable,
      error: observable,
      retention: observable,
      bridge: observable,
      runtime: observable,
      report: observable,
      stations: observable,
      stationsLoading: observable,
      stationError: observable,
      load: action,
      setLoading: action,
      setLoaded: action,
      setRuntime: action,
      setReport: action,
      setRetention: action,
      setBridge: action,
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
        const json: SettingsReply = await res.json();
        this.setRetention(json.settings.retention);
        this.setBridge(json.settings.bridge);
        if (json.runtime) this.setRuntime(json.runtime);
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

  setRuntime(runtime: Runtime): void {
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
    this.retention = DEFAULT_RETENTION;
    this.bridge = DEFAULT_BRIDGE;
    this.runtime = { retentionLastRun: null };
    this.report = "";
    this.stations = [];
    this.stationsLoading = false;
    this.stationError = "";
  }

  setRetention(value: Retention): void {
    this.retention = value;
  }

  setBridge(value: Omit<Bridge, "ownerId">): void {
    this.bridge = value;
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
