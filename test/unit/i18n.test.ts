import { describe, it, expect, beforeEach } from "vitest";
import {
  translations,
  sensorTranslations,
  cardinalLabels,
  compassAxisLabels,
  i18n,
  t,
  tSensor,
} from "../../client/i18n/i18n";
import moment from "../../client/misc/dateFormatter";

describe("i18n", () => {
  beforeEach(() => {
    i18n.setLang("en");
  });

  it("has matching translation keys in en and sk", () => {
    const enKeys = Object.keys(translations.en).sort();
    const skKeys = Object.keys(translations.sk).sort();
    expect(skKeys).toEqual(enKeys);
  });

  it("has matching sensor translation keys in en and sk", () => {
    const enSensorKeys = Object.keys(sensorTranslations.en).sort();
    const skSensorKeys = Object.keys(sensorTranslations.sk).sort();
    expect(skSensorKeys).toEqual(enSensorKeys);
  });

  it("has 16 cardinal labels and 4 compass axis labels for each language", () => {
    expect(cardinalLabels.en).toHaveLength(16);
    expect(cardinalLabels.sk).toHaveLength(16);
    expect(Object.keys(compassAxisLabels.en).sort()).toEqual([
      "E",
      "N",
      "S",
      "W",
    ]);
    expect(Object.keys(compassAxisLabels.sk).sort()).toEqual([
      "E",
      "N",
      "S",
      "W",
    ]);
  });

  it("toggles and sets language", () => {
    expect(i18n.lang).toBe("en");
    i18n.toggleLang();
    expect(i18n.lang).toBe("sk");
    i18n.toggleLang();
    expect(i18n.lang).toBe("en");
    i18n.setLang("sk");
    expect(i18n.lang).toBe("sk");
  });

  it("translates keys and interpolates variables", () => {
    i18n.setLang("en");
    expect(t("header.settings")).toBe("Settings");
    expect(t("dom.circuitsActive", { active: 2, cap: "6.91" })).toBe(
      "2 of 10 circuits active (6.91 kW cap)",
    );
    expect(t("settings.lastRun", { val: t("settings.never") })).toBe(
      "Last run: never",
    );

    i18n.setLang("sk");
    expect(t("header.settings")).toBe("Nastavenia");
    expect(t("dom.circuitsActive", { active: 2, cap: "6.91" })).toBe(
      "Aktívne okruhy: 2 z 10 (max 6.91 kW)",
    );
    expect(t("settings.lastRun", { val: t("settings.never") })).toBe(
      "Posledný beh: nikdy",
    );
  });

  it("translates sensor names and falls back to default label", () => {
    i18n.setLang("en");
    expect(tSensor("temp", "Fallback")).toBe("Temp");
    expect(tSensor("unknown_sensor", "Fallback")).toBe("Fallback");

    i18n.setLang("sk");
    expect(tSensor("temp", "Fallback")).toBe("Teplota");
    expect(tSensor("unknown_sensor", "Fallback")).toBe("Fallback");
  });

  it("formats day ordinals correctly for sk and en", () => {
    const date = new Date("2026-12-07T08:00:00");
    i18n.setLang("sk");
    expect(moment(date).format("Do")).toBe("7.");

    i18n.setLang("en");
    expect(moment(date).format("Do")).toBe("7th");
  });
});
