import type { AppContext } from "../appContext";
import AuthData from "./authData";

export default class AuthCtrl {
  authData: AuthData;

  timer: ReturnType<typeof setInterval> | null = null;

  appContext!: AppContext;

  constructor(appContext: AppContext) {
    this.appContext = appContext;
    this.authData = new AuthData();
  }

  checkAuth() {
    if (
      this.authData.expiresAt !== null &&
      Date.now() > this.authData.expiresAt
    ) {
      this.authData.cancelAuth();
      this.appContext.settingsCtrl.reset();
    }
  }

  start() {
    this.fetchProfile();
    this.timer = setInterval(() => {
      this.checkAuth();
    }, 1000);
  }

  async fetchProfile() {
    try {
      const res = await fetch("/api/getUserProfile", {
        headers: {
          "Content-Type": "application/json",
        },
      });
      const json = await res.json();
      if (json?.user != null) {
        const { isAdmin, user } = json;
        this.setAuth(
          user.given_name,
          user.family_name,
          user.expiresAt,
          user.id,
          user.createdAt,
          isAdmin,
          user.email,
        );
      } else {
        this.authData.cancelAuth();
        this.appContext.settingsCtrl.reset();
        this.appContext.fetchCfg();
        this.appContext.reconnectEvents();
      }
    } catch (e) {
      console.error("fetchProfile failed:", e);
      this.authData.cancelAuth();
      this.appContext.settingsCtrl.reset();
      this.appContext.fetchCfg();
      this.appContext.reconnectEvents();
    }
  }

  setAuth(
    given_name: string,
    family_name: string,
    expiresAt: number,
    id: string,
    createdAt: number,
    isAdmin: boolean | null,
    email: string | null = null,
  ) {
    this.authData.setAuth(
      given_name,
      family_name,
      expiresAt,
      id,
      createdAt,
      isAdmin,
      email,
    );
    this.appContext.fetchCfg();
    this.appContext.reconnectEvents();
  }

  async logout() {
    this.authData.cancelAuth();
    this.appContext.settingsCtrl.reset();
    try {
      await fetch("/api/logout", { method: "POST" });
    } catch (e) {
      console.error("logout request failed:", e);
    } finally {
      this.appContext.fetchCfg();
      this.appContext.reconnectEvents();
    }
  }
}
