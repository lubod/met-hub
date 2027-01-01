import { describe, it, expect } from "vitest";
import { avgWind, deg2rad, rad2deg, round } from "../src/common/units";

describe("deg2rad", () => {
  it("converts 0 to 0", () => {
    expect(deg2rad(0)).toBe(0);
  });
  it("converts 180 to PI", () => {
    expect(deg2rad(180)).toBeCloseTo(Math.PI);
  });
  it("converts 360 to 2*PI", () => {
    expect(deg2rad(360)).toBeCloseTo(2 * Math.PI);
  });
});

describe("rad2deg", () => {
  it("converts 0 to 0", () => {
    expect(rad2deg(0)).toBe(0);
  });
  it("converts PI to 180", () => {
    expect(rad2deg(Math.PI)).toBeCloseTo(180);
  });
  it("round-trips with deg2rad", () => {
    expect(rad2deg(deg2rad(90))).toBeCloseTo(90);
    expect(rad2deg(deg2rad(270))).toBeCloseTo(270);
  });
});

describe("round", () => {
  it("rounds down correctly", () => {
    expect(round(1.2349, 2)).toBe(1.23);
  });
  it("rounds up correctly", () => {
    expect(round(1.2351, 2)).toBe(1.24);
  });
  it("rounds to 0 decimals", () => {
    expect(round(1.6, 0)).toBe(2);
    expect(round(1.4, 0)).toBe(1);
  });
  it("handles negative values (Math.round rounds toward +∞ at .5)", () => {
    // Math.round(-12.5) = -12, so round(-1.25, 1) = -1.2
    expect(round(-1.25, 1)).toBe(-1.2);
  });
  it("handles precision 1", () => {
    expect(round(23.456, 1)).toBe(23.5);
  });
});

describe("avgWind", () => {
  it("single direction passes through unchanged", () => {
    expect(avgWind([90])).toBe(90);
    expect(avgWind([0])).toBe(0);
    expect(avgWind([270])).toBe(270);
  });

  it("averages East and South to SE (~135°)", () => {
    expect(avgWind([90, 180])).toBeCloseTo(135, 0);
  });

  it("wraps correctly across North — 350° and 10° average near 0°", () => {
    const result = avgWind([350, 10]);
    // Should be near 0 (North), not 180 (South)
    expect(result < 20 || result > 340).toBe(true);
  });

  it("always returns a value in the [0, 360) range", () => {
    // Even degenerate inputs should stay in range
    for (const dirs of [
      [0, 180],
      [90, 270],
      [45, 135, 225, 315],
    ]) {
      const result = avgWind(dirs);
      expect(result).toBeGreaterThanOrEqual(0);
      expect(result).toBeLessThan(360);
    }
  });

  it("all same direction averages to that direction", () => {
    expect(avgWind([45, 45, 45])).toBeCloseTo(45, 0);
  });
});
