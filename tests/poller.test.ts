import { describe, expect, it } from "vitest";
import { MockAdapter } from "@/lib/adapters/mock";
import { createAdapter } from "@/lib/adapters";
import { bucket5, dailyRow, secretFor } from "@/lib/poller";
import { dailyPoaKwhM2, irradianceAt, openMeteoUrl, parseOpenMeteo } from "@/lib/weather";

describe("weather", () => {
  const json = {
    hourly: {
      time: ["2026-12-03T11:00", "2026-12-03T12:00", "2026-12-03T13:00"],
      temperature_2m: [30, 31, 31],
      cloud_cover: [20, 30, 40],
      global_tilted_irradiance: [800, 900, 700],
      precipitation: [0, 0, 1.2],
      weather_code: [1, 2, 61],
    },
  };
  it("parses Manila local hours to UTC", () => {
    const h = parseOpenMeteo(json);
    expect(h[0].ts).toBe("2026-12-03T03:00:00.000Z");
    expect(h[2].rainMm).toBe(1.2);
  });
  it("integrates plane-of-array energy and interpolates irradiance", () => {
    const h = parseOpenMeteo(json);
    const start = new Date("2026-12-02T16:00:00Z");
    expect(dailyPoaKwhM2(h, start, new Date("2026-12-03T10:00:00Z"))).toBeCloseTo(2.4);
    expect(dailyPoaKwhM2(h, start, new Date("2026-12-03T04:30:00Z"))).toBeCloseTo(0.8 + 0.9 + 0.35);
    expect(irradianceAt(h, new Date("2026-12-03T03:00:00Z"))).toBeCloseTo(850);
  });
  it("asks Open-Meteo for tilted irradiance in Manila time", () => {
    const u = openMeteoUrl(14.5995, 120.9842, 12, -45);
    expect(u).toContain("global_tilted_irradiance");
    expect(u).toContain("tilt=12");
    expect(u).toContain("azimuth=-45");
    expect(u).toContain("timezone=Asia%2FManila");
  });
});

describe("poller helpers", () => {
  it("buckets readings to 5 minutes", () => {
    expect(bucket5("2026-12-03T04:07:59Z")).toBe("2026-12-03T04:05:00.000Z");
  });
  it("only reads brand secret variables", () => {
    expect(secretFor("SOLIS_KEY_SECRET", { SOLIS_KEY_SECRET: "x" })).toBe("x");
    expect(() => secretFor("SUPABASE_SERVICE_ROLE_KEY", {})).toThrow();
    expect(secretFor(null, {})).toBeUndefined();
  });
  it("builds a daily row with PR and savings", () => {
    const now = new Date("2026-12-03T10:00:00Z");
    const hours = parseOpenMeteo({ hourly: { time: ["2026-12-03T12:00"], global_tilted_irradiance: [5000] } });
    const row = dailyRow(
      { id: "p1", capacity_kwp: 10 },
      { brandPlantId: "x", measuredAt: now.toISOString(), online: true, pvKw: 0, loadKw: 0, gridKw: 0, batteryKw: null, batterySoc: null,
        today: { date: "2026-12-03", pvKwh: 40, loadKwh: 50, importKwh: 20, exportKwh: 10, chargeKwh: 0, dischargeKwh: 0 } },
      hours, { import_rate_php: 12, export_rate_php: 6 }, now,
    );
    expect(row.poa_kwh_m2).toBeCloseTo(5);
    expect(row.pr).toBeCloseTo(0.8);
    expect(row.savings_php).toBeCloseTo(30 * 12 + 10 * 6);
  });
});

describe("mock adapter", () => {
  it("serves plants, snapshots and alarms like a brand API", async () => {
    const a = new MockAdapter(() => new Date("2026-12-03T05:00:00Z")); // 1 PM Manila
    const plants = await a.listPlants();
    const snaps = await a.getSnapshots();
    expect(plants.length).toBeGreaterThan(3);
    expect(snaps).toHaveLength(plants.length);
    expect(snaps.every((s) => s.today.date === "2026-12-03")).toBe(true);
    expect(snaps.some((s) => (s.pvKw ?? 0) > 1)).toBe(true);
    const alarms = await a.listAlarms();
    expect(alarms.some((x) => x.severity === "critical")).toBe(true);
  });
  it("factory refuses brands without an adapter", () => {
    expect(() => createAdapter({ accountId: "a", brand: "huawei" })).toThrow(/No adapter/);
    expect(() => createAdapter({ accountId: "a", brand: "solis" })).toThrow(/KeyID/);
  });
});

describe("day closing and weather sharing", () => {
  it("brand daily totals replace the last snapshot and the day becomes final", async () => {
    const { closeDayRow, weatherKey } = await import("@/lib/poller");
    const r = { plant_id: "p", day: "2026-12-02", pv_kwh: 40, load_kwh: 30, import_kwh: 5, export_kwh: 10, charge_kwh: 0, discharge_kwh: 0, poa_kwh_m2: 5, final: false };
    const row = closeDayRow({ capacity_kwp: 10 }, r,
      { date: "2026-12-02", pvKwh: 41, loadKwh: 45, importKwh: 9, exportKwh: null, chargeKwh: null, dischargeKwh: 6 }, { import_rate_php: 10, export_rate_php: 5 });
    expect(row.final).toBe(true);
    expect(row.load_kwh).toBe(45);
    expect(row.export_kwh).toBe(10); // kept ours where the brand had none
    expect(row.pr).toBeCloseTo(0.82);
    expect(row.savings_php).toBeCloseTo((41 - 10 - 0 + 6) * 10 + 10 * 5);
    expect(weatherKey({ latitude: 14.60123, longitude: 120.98444 })).toBe(weatherKey({ latitude: 14.6049, longitude: 120.9811 }));
    expect(weatherKey({ latitude: null, longitude: 1 })).toBeNull();
  });
});

describe("Open-Meteo plan", () => {
  it("uses the commercial endpoint and key when set", async () => {
    const { openMeteoBase, openMeteoUrl } = await import("@/lib/weather");
    expect(openMeteoBase({}).base).toBe("https://api.open-meteo.com");
    const cfg = openMeteoBase({ OPEN_METEO_API_KEY: "k" });
    expect(cfg.base).toBe("https://customer-api.open-meteo.com");
    expect(openMeteoUrl(14, 121, 10, 0, cfg)).toContain("apikey=k");
  });
});

describe("day closing retry pace", () => {
  it("retries a still-open past day at most hourly", async () => {
    const { recentlyTried } = await import("@/lib/poller");
    const now = new Date("2026-12-03T02:00:00Z"); // 10 AM Manila, Dec 3
    expect(recentlyTried({ day: "2026-12-02", fetched_at: "2026-12-02T10:55:00Z" }, now)).toBe(false); // last daytime snapshot
    expect(recentlyTried({ day: "2026-12-02", fetched_at: "2026-12-03T01:30:00Z" }, now)).toBe(true);
    expect(recentlyTried({ day: "2026-12-02", fetched_at: "2026-12-03T00:30:00Z" }, now)).toBe(false);
  });
});
