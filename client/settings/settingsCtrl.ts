import SettingsData, { ManagedStation } from "./settingsData";

export default class SettingsCtrl {
  data: SettingsData;

  constructor() {
    this.data = new SettingsData();
  }

  async load(): Promise<void> {
    this.data.load();
  }

  reset(): void {
    this.data.reset();
  }

  async save(section: "mqtt" | "retention" | "bridge"): Promise<boolean> {
    this.data.setSaving(section);
    this.data.setError("");
    try {
      const body =
        section === "mqtt"
          ? { ...this.data.mqtt }
          : section === "retention"
          ? { ...this.data.retention }
          : { ...this.data.bridge };
      const res = await fetch(`/api/settings/${section}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.msg || `HTTP ${res.status}`);
      }
      const json = await res.json();
      if (section === "mqtt") this.data.setMqtt(json.settings.mqtt);
      if (section === "retention") this.data.setRetention(json.settings.retention);
      if (section === "bridge") this.data.setBridge(json.settings.bridge);
      return true;
    } catch (err) {
      this.data.setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      this.data.setSaving(null);
    }
  }

  async runRetention(): Promise<void> {
    this.data.setSaving("retention-run");
    this.data.setError("");
    try {
      const res = await fetch("/api/settings/retention/run", { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const report = await res.json();
      this.data.setReport(
        `${report.totalDeleted} rows removed in ${
          Math.round(report.durationMs / 100) / 10
        } s${report.partial ? " (partial — duration cap)" : ""}`,
      );
      await this.load();
    } catch (err) {
      this.data.setError(err instanceof Error ? err.message : String(err));
    } finally {
      this.data.setSaving(null);
    }
  }

  async generateCredentials(): Promise<void> {
    this.data.setSaving("creds");
    this.data.setError("");
    try {
      const res = await fetch("/api/mqtt/credentials", { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.data.setCreds(await res.json());
    } catch (err) {
      this.data.setError(err instanceof Error ? err.message : String(err));
    } finally {
      this.data.setSaving(null);
    }
  }

  async revokeCredentials(): Promise<void> {
    this.data.setSaving("creds");
    this.data.setError("");
    try {
      const res = await fetch("/api/mqtt/credentials", { method: "DELETE" });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.msg || `HTTP ${res.status}`);
      }
      this.data.clearCreds();
    } catch (err) {
      this.data.setError(err instanceof Error ? err.message : String(err));
    } finally {
      this.data.setSaving(null);
    }
  }

  async loadStations(): Promise<void> {
    this.data.setStationsLoading(true);
    this.data.setStationError("");
    try {
      const res = await fetch("/api/stations/manage", {
        headers: { "Content-Type": "application/json" },
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.msg || `HTTP ${res.status}`);
      }
      const list = (await res.json()) as ManagedStation[];
      this.data.setStations(list);
    } catch (err) {
      this.data.setStationError(
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      this.data.setStationsLoading(false);
    }
  }

  async updateStation(
    id: string,
    patch: { place?: string; public?: boolean },
  ): Promise<boolean> {
    this.data.setSaving(`station:${id}`);
    this.data.setStationError("");
    try {
      const res = await fetch(`/api/stations/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.msg || `HTTP ${res.status}`);
      }
      const updated = (await res.json()) as ManagedStation;
      this.data.updateManagedStation(updated);
      return true;
    } catch (err) {
      this.data.setStationError(
        err instanceof Error ? err.message : String(err),
      );
      return false;
    } finally {
      this.data.setSaving(null);
    }
  }

  async deleteStation(id: string): Promise<boolean> {
    this.data.setSaving(`station:${id}`);
    this.data.setStationError("");
    try {
      const res = await fetch(`/api/stations/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.msg || `HTTP ${res.status}`);
      }
      this.data.removeManagedStation(id);
      return true;
    } catch (err) {
      this.data.setStationError(
        err instanceof Error ? err.message : String(err),
      );
      return false;
    } finally {
      this.data.setSaving(null);
    }
  }

  async grantAccess(stationId: string, email: string): Promise<boolean> {
    this.data.setSaving(`access:${stationId}`);
    this.data.setStationError("");
    try {
      const res = await fetch(
        `/api/stations/${encodeURIComponent(stationId)}/access`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
        },
      );
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.msg || `HTTP ${res.status}`);
      }
      const body = (await res.json()) as {
        stationId: string;
        sharedWith: string[];
      };
      const existing = this.data.stations.find((s) => s.id === stationId);
      if (existing) {
        this.data.updateManagedStation({
          ...existing,
          sharedWith: body.sharedWith,
        });
      }
      return true;
    } catch (err) {
      this.data.setStationError(
        err instanceof Error ? err.message : String(err),
      );
      return false;
    } finally {
      this.data.setSaving(null);
    }
  }

  async revokeAccess(stationId: string, email: string): Promise<boolean> {
    this.data.setSaving(`access:${stationId}`);
    this.data.setStationError("");
    try {
      const res = await fetch(
        `/api/stations/${encodeURIComponent(stationId)}/access`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
        },
      );
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.msg || `HTTP ${res.status}`);
      }
      const body = (await res.json()) as {
        stationId: string;
        sharedWith: string[];
      };
      const existing = this.data.stations.find((s) => s.id === stationId);
      if (existing) {
        this.data.updateManagedStation({
          ...existing,
          sharedWith: body.sharedWith,
        });
      }
      return true;
    } catch (err) {
      this.data.setStationError(
        err instanceof Error ? err.message : String(err),
      );
      return false;
    } finally {
      this.data.setSaving(null);
    }
  }
}
