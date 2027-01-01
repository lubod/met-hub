import { describe, it, expect } from "vitest";
import { computeChartDomains } from "../src/charts/chartsCtrl";

describe("computeChartDomains", () => {
  it("computes proper padding for sub-zero temperatures without clipping", () => {
    const { yDomainMin, yDomainMax } = computeChartDomains(-10, -2, true, "");
    expect(yDomainMin).toBeLessThanOrEqual(-10);
    expect(yDomainMax).toBeGreaterThanOrEqual(-2);
  });

  it("pads high atmospheric pressure relative to span instead of absolute magnitude", () => {
    const { yDomainMin, yDomainMax } = computeChartDomains(
      1010,
      1015,
      false,
      "",
    );
    expect(yDomainMin).toBe(1009);
    expect(yDomainMax).toBe(1016);
  });

  it("clamps non-negative sensors at zero", () => {
    const { yDomainMin } = computeChartDomains(0, 10, false, "");
    expect(yDomainMin).toBe(0);
  });

  it("forces zero baseline only for boolean _heat overlays, not _reqall overlays", () => {
    expect(
      computeChartDomains(20, 24, false, "living_room_heat").yDomainMin,
    ).toBe(0);
    expect(
      computeChartDomains(20, 24, false, "living_room_reqall").yDomainMin,
    ).toBe(19);
  });
});
