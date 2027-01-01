import { describe, it, expect } from "vitest";
import AuthData from "../src/auth/authData";

describe("AuthData routing state", () => {
  it("updates location via setLocation", () => {
    const auth = new AuthData();
    auth.setLocation("/settings");
    expect(auth.location).toBe("/settings");
  });

  it("preserves /settings when setAuth resolves", () => {
    const auth = new AuthData();
    auth.setLocation("/settings");
    auth.setAuth(
      "Lubo",
      "Drobny",
      Date.now() + 60_000,
      "u1",
      Date.now(),
      false,
      "u1@example.com",
    );
    expect(auth.isAuth).toBe(true);
    expect(auth.location).toBe("/settings");
  });

  it("normalizes non-settings paths like /callback to / on setAuth", () => {
    const auth = new AuthData();
    auth.setLocation("/callback");
    auth.setAuth(
      "Lubo",
      "Drobny",
      Date.now() + 60_000,
      "u1",
      Date.now(),
      true,
      "u1@example.com",
    );
    expect(auth.location).toBe("/");
  });

  it("resets location to / on cancelAuth", () => {
    const auth = new AuthData();
    auth.setLocation("/settings");
    auth.cancelAuth();
    expect(auth.isAuth).toBe(false);
    expect(auth.location).toBe("/");
  });
});
