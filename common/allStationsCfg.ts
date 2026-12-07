/* eslint-disable import/prefer-default-export */
import { dom } from "../server/dom";
import redisClient from "../server/redisClient";
import { IMeasurement } from "../server/measurement";
import StationWU from "../server/stationWU";
import StationEcowitt from "../server/stationEcowitt";
import StationJson from "../server/stationJson";
import { StationCfg } from "./stationCfg";
import { StationType } from "./stationType";
import { create } from "../server/db";
import * as configStore from "../server/configStore";

export const ALL_STATIONS_CFG = "ALL_STATIONS_CFG";

// Pub/sub channel: station/access mutations notify other processes (store,
// mqtt broker) to hot-reload without a restart.
export const STATIONS_CFG_CHANGED = "STATIONS_CFG_CHANGED";

export interface IStation {
  lat: number;
  lon: number;
  type: StationType;
  place: string;
  passkey: string;
  id: string;
  measurement: IMeasurement;
  public: boolean;
  owner: string;
  canViewHistory?: boolean;
}

export class AllStationsCfg {
  map: Map<string, IStation> = new Map();

  userStations: Map<string, Set<string>> = new Map();

  publicStations: Set<string> = new Set();

  passkey2IDMap: Map<string, string> = new Map();

  stationAccess: Map<string, Set<string>> = new Map();

  emailStations: Map<string, Set<string>> = new Map();

  measurements: Array<IMeasurement> = [];

  getMeas(station: Pick<IStation, "type" | "id">): IMeasurement {
    switch (station.type) {
      case StationType.Dom:
        return dom;
      case StationType.Garni1025Arcus:
      case StationType.GoGenMe3900:
      case StationType.WU:
        return new StationWU(station.id);
      case StationType.Ecowitt:
        return new StationEcowitt(station.id);
      case StationType.Json:
        return new StationJson(station.id);
      default:
        throw new Error(`Unknown station type ${station.type}`);
    }
  }

  set(station: IStation) {
    const oldStation = this.map.get(station.id);
    const exists = oldStation != null;

    if (oldStation) {
      if (oldStation.passkey && oldStation.passkey !== station.passkey) {
        if (this.passkey2IDMap.get(oldStation.passkey) === station.id) {
          this.passkey2IDMap.delete(oldStation.passkey);
        }
      }
      if (oldStation.owner && oldStation.owner !== station.owner) {
        const prevOwnerStations = this.userStations.get(oldStation.owner);
        if (prevOwnerStations) {
          prevOwnerStations.delete(station.id);
          if (prevOwnerStations.size === 0) {
            this.userStations.delete(oldStation.owner);
          }
        }
      }
    }

    this.map.set(station.id, station);
    if (station.passkey != null && station.passkey !== "") {
      this.passkey2IDMap.set(station.passkey, station.id);
    }

    if (station.owner) {
      let mys = this.userStations.get(station.owner);
      if (mys == null) {
        mys = new Set();
      }
      mys.add(station.id);
      this.userStations.set(station.owner, mys);
    }

    if (!exists) {
      this.measurements.push(station.measurement);
    } else if (oldStation) {
      const idx = this.measurements.indexOf(oldStation.measurement);
      if (idx !== -1) {
        this.measurements[idx] = station.measurement;
      } else {
        this.measurements.push(station.measurement);
      }
    }

    if (station.public) {
      this.publicStations.add(station.id);
    } else {
      this.publicStations.delete(station.id);
    }
  }

  remove(stationId: string) {
    const oldStation = this.map.get(stationId);
    this.map.delete(stationId);
    this.publicStations.delete(stationId);
    this.setStationAccess(stationId, []);
    this.stationAccess.delete(stationId);

    if (oldStation) {
      if (
        oldStation.passkey &&
        this.passkey2IDMap.get(oldStation.passkey) === stationId
      ) {
        this.passkey2IDMap.delete(oldStation.passkey);
      }
      if (oldStation.owner) {
        const mys = this.userStations.get(oldStation.owner);
        if (mys) {
          mys.delete(stationId);
          if (mys.size === 0) {
            this.userStations.delete(oldStation.owner);
          }
        }
      }
      const idx = this.measurements.indexOf(oldStation.measurement);
      if (idx !== -1) {
        this.measurements.splice(idx, 1);
      }
    }
  }

  setStationAccess(stationId: string, emails: Iterable<string>) {
    const prev = this.stationAccess.get(stationId);
    if (prev) {
      for (const email of prev) {
        const set = this.emailStations.get(email);
        if (set) {
          set.delete(stationId);
          if (set.size === 0) {
            this.emailStations.delete(email);
          }
        }
      }
    }

    const next = new Set<string>();
    for (const raw of emails) {
      const email = raw.trim().toLowerCase();
      if (!email) continue;
      next.add(email);
      let set = this.emailStations.get(email);
      if (!set) {
        set = new Set<string>();
        this.emailStations.set(email, set);
      }
      set.add(stationId);
    }
    this.stationAccess.set(stationId, next);
  }

  getStationAccessEmails(stationId: string): string[] {
    const set = this.stationAccess.get(stationId);
    return set ? [...set].sort() : [];
  }

  getStationsSharedWithEmail(email: string): Set<string> | undefined {
    const normalized = email.trim().toLowerCase();
    if (!normalized) return undefined;
    return this.emailStations.get(normalized);
  }

  hasEmailAccess(stationId: string, email: string): boolean {
    const normalized = email.trim().toLowerCase();
    if (!normalized) return false;
    return this.stationAccess.get(stationId)?.has(normalized) ?? false;
  }

  async readCfg() {
    console.log("READ CFG");
    const [rows, accessMap] = await Promise.all([
      configStore.listStations(),
      configStore.listAllStationAccess(),
    ]);

    this.map.clear();
    this.userStations.clear();
    this.publicStations.clear();
    this.passkey2IDMap.clear();
    this.stationAccess.clear();
    this.emailStations.clear();
    // Preserve array reference so Aggregator sees updates cleanly.
    this.measurements.length = 0;

    for (const row of rows) {
      let measurement: IMeasurement;
      try {
        measurement = this.getMeas(row);
      } catch (e) {
        console.error(
          "readCfg: unknown station type, skipping:",
          row.id,
          row.type,
        );
        continue;
      }
      const station: IStation = { ...row, measurement };
      const logStation = {
        ...station,
        passkey: station.passkey ? "***" : undefined,
      };
      console.info(JSON.stringify(logStation));
      this.set(station);
    }

    for (const [sid, emails] of accessMap.entries()) {
      this.setStationAccess(sid, emails);
    }
  }

  async writeCfg() {
    console.log("WRITE CFG");
    await Promise.all(
      [...this.map.values()].map((value) =>
        configStore.insertStation({
          id: value.id,
          owner: value.owner,
          place: value.place,
          type: value.type,
          lat: value.lat,
          lon: value.lon,
          passkey: value.passkey,
          public: value.public,
        }),
      ),
    );
  }

  getStations() {
    return this.map;
  }

  getMeasurements() {
    return this.measurements;
  }

  getDefaultStationID(): string | undefined {
    return [...this.map.keys()][0];
  }

  getSecondDefaultStationID(): string | undefined {
    return [...this.map.keys()][1];
  }

  getDefaultStation(): IStation | undefined {
    const id = this.getDefaultStationID();
    return id != null ? this.map.get(id) : undefined;
  }

  passkey2ID(passkey: string) {
    return this.passkey2IDMap.get(passkey);
  }

  getStationByPasskey(passkey: string) {
    const id = this.passkey2ID(passkey);
    return id != null ? this.map.get(id) : undefined;
  }

  getStationByID(ID: string) {
    return this.map.get(ID);
  }

  getStationsByUser(userID: string) {
    return this.userStations.get(userID);
  }

  getStationCfg(stationID: string) {
    return new StationCfg(stationID);
  }

  getPublicStations() {
    return this.publicStations;
  }

  async addStation(stationInput: Omit<IStation, "measurement">) {
    const measurement = this.getMeas(stationInput);
    // Table must exist before the first datapoint arrives; create() throws on
    // failure so provisioning problems surface cleanly without orphan config rows.
    if (stationInput.type !== StationType.Dom) {
      await create(stationInput.id);
    }
    await configStore.insertStation(stationInput);
    this.set({ ...stationInput, measurement });
    await redisClient.publish(STATIONS_CFG_CHANGED, stationInput.id);
  }

  async updateStation(
    id: string,
    patch: { place?: string; public?: boolean; lat?: number; lon?: number },
  ): Promise<IStation | null> {
    const updated = await configStore.updateStation(id, patch);
    if (updated == null) return null;
    const existing = this.map.get(id);
    const measurement =
      existing && existing.type === updated.type
        ? existing.measurement
        : this.getMeas(updated);
    const full: IStation = { ...updated, measurement };
    this.set(full);
    await redisClient.publish(STATIONS_CFG_CHANGED, id);
    return full;
  }

  async deleteStation(id: string): Promise<boolean> {
    if (id === "dom") {
      throw new Error("Cannot delete dom station");
    }
    const existing = this.map.get(id);
    const ok = await configStore.deleteStation(id);
    if (!ok) return false;
    this.remove(id);

    const redisKeys = existing
      ? [
          existing.measurement.getRedisLastDataKey(),
          existing.measurement.getRedisTrendKey(),
          existing.measurement.getRedisRawDataKey(),
        ]
      : [
          `station_${id}-last`,
          `station_${id}-trend`,
          `station_${id}-minute-data`,
        ];
    try {
      await redisClient.del(redisKeys);
    } catch (err) {
      console.warn(`deleteStation(${id}): Redis cleanup warning:`, err);
    }
    await redisClient.publish(STATIONS_CFG_CHANGED, `deleted:${id}`);
    return true;
  }

  async grantAccess(
    stationId: string,
    email: string,
    grantedBy: string,
  ): Promise<string[]> {
    await configStore.grantStationAccess(stationId, email, grantedBy);
    const next = new Set(this.stationAccess.get(stationId) ?? []);
    next.add(email.trim().toLowerCase());
    this.setStationAccess(stationId, next);
    await redisClient.publish(STATIONS_CFG_CHANGED, `acl:${stationId}`);
    return this.getStationAccessEmails(stationId);
  }

  async revokeAccess(stationId: string, email: string): Promise<string[]> {
    await configStore.revokeStationAccess(stationId, email);
    const next = new Set(this.stationAccess.get(stationId) ?? []);
    next.delete(email.trim().toLowerCase());
    this.setStationAccess(stationId, next);
    await redisClient.publish(STATIONS_CFG_CHANGED, `acl:${stationId}`);
    return this.getStationAccessEmails(stationId);
  }

  async reloadFromNotification(message: string): Promise<void> {
    if (message.startsWith("deleted:")) {
      this.remove(message.slice("deleted:".length));
      return;
    }
    if (message.startsWith("acl:")) {
      const sid = message.slice("acl:".length);
      const entries = await configStore.listStationAccess(sid);
      this.setStationAccess(
        sid,
        entries.map((e) => e.email),
      );
      return;
    }
    const row = await configStore.getStationRow(message);
    if (row == null) {
      this.remove(message);
      return;
    }
    const existing = this.map.get(row.id);
    const measurement =
      existing && existing.type === row.type
        ? existing.measurement
        : this.getMeas(row);
    this.set({ ...row, measurement });
    const entries = await configStore.listStationAccess(row.id);
    this.setStationAccess(
      row.id,
      entries.map((e) => e.email),
    );
  }
}
