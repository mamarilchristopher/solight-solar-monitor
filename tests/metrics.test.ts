import { describe, expect, it } from "vitest";
import { co2AvoidedKg, directSelfUse, expectedKw, performanceRatio, plantStatus, savingsPhp, selfConsumptionPct, soilingLoss, specificYield } from "@/lib/metrics";
import { addDays, isNight, manilaDate, manilaHour, manilaMidnightUtc } from "@/lib/time";

const split = { pvKwh: 100, loadKwh: 120, importKwh: 40, exportKwh: 20, chargeKwh: 10, dischargeKwh: 8 };

describe("metrics", () => {
  it("performance ratio and yield", () => {
    expect(performanceRatio(128, 32, 5)).toBeCloseTo(0.8);
    expect(performanceRatio(10, 32, 0.1)).toBeNull();
    expect(specificYield(128, 32)).toBe(4);
    expect(expectedKw(32, 1000)).toBeCloseTo(25.6);
  });
  it("savings count self-use and battery at import rate, export at export rate", () => {
    expect(directSelfUse(split)).toBe(70);
    expect(savingsPhp(split, 13, 6.5)).toBeCloseTo((70 + 8) * 13 + 20 * 6.5);
    expect(selfConsumptionPct(split)).toBe(80);
    expect(co2AvoidedKg(100)).toBeCloseTo(70);
  });
  it("status priorities", () => {
    const base = { online: true, activeCriticalAlarms: 0, activeWarningAlarms: 0, pr: 0.8, minutesSinceData: 3, isDaytime: true };
    expect(plantStatus(base).level).toBe("good");
    expect(plantStatus({ ...base, activeCriticalAlarms: 1 }).label).toBe("Fault");
    expect(plantStatus({ ...base, online: false }).label).toBe("Offline");
    expect(plantStatus({ ...base, online: false, isDaytime: false }).level).toBe("good");
    expect(plantStatus({ ...base, minutesSinceData: 40 }).label).toBe("No recent data");
    expect(plantStatus({ ...base, pr: 0.6 }).label).toBe("Low output");
  });
  it("soiling needs a PR drop with no rain", () => {
    const days = Array.from({ length: 12 }, (_, i) => ({ pr: 0.82 - i * 0.012, rainMm: 0 }));
    expect(soilingLoss(days, 10)).toBeGreaterThan(0);
    expect(soilingLoss(days.map((d, i) => (i === 10 ? { ...d, rainMm: 12 } : d)), 10)).toBeNull();
  });
});

describe("Manila time", () => {
  it("handles the +08:00 day boundary", () => {
    const t = new Date("2026-12-02T16:30:00Z"); // 00:30 Dec 3 in Manila
    expect(manilaDate(t)).toBe("2026-12-03");
    expect(manilaHour(t)).toBeCloseTo(0.5);
    expect(manilaMidnightUtc("2026-12-03").toISOString()).toBe("2026-12-02T16:00:00.000Z");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(isNight(t)).toBe(true);
    expect(isNight(new Date("2026-12-03T04:00:00Z"))).toBe(false);
  });
});
