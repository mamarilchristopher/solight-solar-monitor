import type { AlarmInfo, BrandAdapter, DailyEnergy, DeviceInfo, PlantInfo, PlantSnapshot } from "./types";
import { DEMO_PLANTS, simulateDay } from "@/lib/demo";
import { addDays, manilaDate, manilaHour } from "@/lib/time";

/**
 * Mock adapter: behaves like a brand API backed by the demo simulator.
 * Lets the poller, database and dashboard run end to end before the Solis key arrives.
 */
export class MockAdapter implements BrandAdapter {
  readonly brand = "mock" as const;
  constructor(private readonly now: () => Date = () => new Date()) {}

  async listPlants(): Promise<PlantInfo[]> {
    return DEMO_PLANTS.map((p) => ({
      brandPlantId: p.id,
      name: p.name,
      capacityKwp: p.kwp,
      batteryKwh: p.batteryKwh,
      latitude: p.lat,
      longitude: p.lon,
      address: p.place,
      timezone: "Asia/Manila",
    }));
  }

  async getSnapshots(): Promise<PlantSnapshot[]> {
    const now = this.now();
    const h = manilaHour(now);
    return DEMO_PLANTS.map((p) => {
      const d = simulateDay(p, h);
      const last = [...d.series].reverse().find((s) => s.measured);
      return {
        brandPlantId: p.id,
        measuredAt: now.toISOString(),
        online: true,
        pvKw: last?.pvKw ?? 0,
        loadKw: last?.loadKw ?? null,
        gridKw: last?.gridKw ?? null,
        batteryKw: null,
        batterySoc: p.batteryKwh ? (d.soc / p.batteryKwh) * 100 : null,
        today: {
          date: manilaDate(now),
          pvKwh: d.pvKwh,
          loadKwh: d.loadKwh,
          importKwh: d.importKwh,
          exportKwh: d.exportKwh,
          chargeKwh: d.chargeKwh,
          dischargeKwh: d.dischargeKwh,
        },
      };
    });
  }

  async getDailyHistory(brandPlantId: string, from: string, to: string): Promise<DailyEnergy[]> {
    const p = DEMO_PLANTS.find((x) => x.id === brandPlantId);
    if (!p) return [];
    const out: DailyEnergy[] = [];
    for (let d = from, i = 0; d <= to && i < 400; d = addDays(d, 1), i++) {
      const y = 3.2 + ((p.seed * (i + 7)) % 17) / 10;
      out.push({ date: d, pvKwh: y * p.kwp, loadKwh: null, importKwh: null, exportKwh: null, chargeKwh: null, dischargeKwh: null });
    }
    return out;
  }

  async listDevices(brandPlantId: string): Promise<DeviceInfo[]> {
    const p = DEMO_PLANTS.find((x) => x.id === brandPlantId);
    if (!p) return [];
    return Array.from({ length: p.inverters }, (_, i) => ({
      brandDeviceId: `${p.id}-inv${i + 1}`,
      brandPlantId,
      kind: "inverter" as const,
      serial: `DEMO${p.seed}${i + 1}`.padEnd(12, "0"),
      model: "Solis S6 (demo)",
      online: !(p.fault && i === p.inverters - 1 && manilaHour(this.now()) > 11.08),
    }));
  }

  async listAlarms(): Promise<AlarmInfo[]> {
    const now = this.now();
    if (manilaHour(now) < 11.08) return [];
    return DEMO_PLANTS.filter((p) => p.fault).map((p) => ({
      brandAlarmId: `${p.id}-${manilaDate(now)}-offline`,
      brandPlantId: p.id,
      deviceSerial: `DEMO${p.seed}${p.inverters}`.padEnd(12, "0"),
      code: "OFFLINE",
      message: `Inverter ${p.inverters} of ${p.inverters} offline`,
      severity: "critical" as const,
      startedAt: new Date(`${manilaDate(now)}T11:05:00+08:00`).toISOString(),
    }));
  }
}
